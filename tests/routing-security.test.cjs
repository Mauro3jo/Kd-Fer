'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const { encode, getToken } = require('next-auth/jwt');
const authSecret = 'synthetic-routing-test-secret';
process.env.NEXTAUTH_SECRET = authSecret;
process.env.NEXTAUTH_URL = 'http://127.0.0.1:9';
const { getRouteRegex } = require('next/dist/shared/lib/router/utils/route-regex');
const { getRouteMatcher } = require('next/dist/shared/lib/router/utils/route-matcher');
const root = path.resolve(__dirname, '..');
const origin = 'https://example.invalid';
const matchSearch = getRouteMatcher(getRouteRegex('/search/[query]'));
const matchProduct = getRouteMatcher(getRouteRegex('/admin/products/[slug]'));
const jsx = (type, props) => ({ type, props });
const componentNames = new Proxy({}, { get: (_, name) => String(name) });

function load(file, overrides = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2019, esModuleInterop: true,
    },
  });
  const fixtureModule = { exports: {} };
  const defaults = {
    react: {
      useState: initial => [initial, () => {}], useContext: () => ({}),
      useEffect: () => {}, useRef: () => ({ current: null }),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'next/link': 'NextLink',
    'next/router': { useRouter: () => ({ query: {} }) },
    '@mui/material': componentNames, '@mui/icons-material': componentNames,
    'react-hook-form': {
      useForm: () => ({
        register: () => ({}), handleSubmit: fn => fn, formState: { errors: {} },
      }),
    },
    '../../context': { CartContext: 'cart', UiContext: 'ui', AuthContext: 'auth' },
    '../../components/layouts': { AuthLayout: 'AuthLayout', ShopLayout: 'ShopLayout' },
    '../../../components/layouts': { AdminLayout: 'AdminLayout' },
    '../../components/products': { ProductList: 'ProductList' },
    '../../utils': { validations: { isEmail: () => true } },
    'next-auth/react': { getSession: async () => ({ user: 'synthetic' }) },
  };
  function fixtureRequire(id) {
    if (id.endsWith('/utils/serverAuth')) return load('utils/serverAuth.ts');
    if (id === 'next-auth/jwt') return { getToken };
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id];
    if (Object.prototype.hasOwnProperty.call(defaults, id)) return defaults[id];
    if (id === '../../utils/returnPath') return load('utils/returnPath.ts');
    throw new Error('Unexpected dependency in isolated routing test: ' + id);
  }
  const fn = vm.runInThisContext('(function(require,module,exports,console,alert){\n' + outputText + '\n})', { filename: file });
  fn(fixtureRequire, fixtureModule, fixtureModule.exports, { log: () => {} }, () => {});
  return fixtureModule.exports;
}
function elements(tree) {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || !tree.props) return [];
  return [tree, ...elements(tree.props.children)];
}
function find(tree, predicate) {
  const result = elements(tree).find(predicate);
  assert.ok(result, 'Expected component event or link');
  return result;
}
function searchFixture(term, visible, loggedIn = false, asPath = '/') {
  const events = [];
  let state = 0;
  const react = {
    useState: initial => [state++ === 0 ? term : visible, () => {}],
    useContext: name => ({
      cart: { numberOfItems: 0 },
      ui: { isMenuOpen: true, toggleSideMenu: () => events.push('toggle') },
      auth: { isLoggedIn: loggedIn, user: loggedIn ? { role: 'client' } : null },
    })[name],
  };
  const router = { asPath, push: url => events.push(url) };
  return { events, overrides: { react, 'next/router': { useRouter: () => router } } };
}
function search(tree) {
  return find(tree, node => node.props.placeholder === 'Buscar...').props;
}
function menuItem(tree, title) {
  return find(tree, node => node.type === 'ListItem' &&
    elements(node).some(child => child.type === 'ListItemText' && child.props.primary === title)).props;
}
function checkedPath(target, matcher, key, expected) {
  const url = new URL(target, origin);
  assert.equal(url.origin, origin);
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  const match = matcher(url.pathname);
  assert.ok(match, 'Dynamic value must stay in a single route segment');
  assert.equal(match[key], expected, 'Next route parameter must equal original input');
}

const searchCases = ['camiseta', 'remera azul', '  talle ñ  ', 'café/niño?x=1#talle&50%'];
const slugCases = ['remera-azul', 'café_niño', 'camiseta/azul?x=1#talle&50%'];
let passed = 0;
let failed = 0;
async function check(name, operation) {
  try { await operation(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.message); }
}
async function run() {
  const adminToken = await encode({ token: { user: { role: 'admin' } }, secret: authSecret, maxAge: 3600 });
  const adminReq = { cookies: { 'next-auth.session-token': adminToken }, headers: {} };
  for (const term of searchCases) {
    await check('Navbar search ' + JSON.stringify(term), () => {
      const fixture = searchFixture(term, true);
      const Navbar = load('components/ui/Navbar.tsx', fixture.overrides).Navbar;
      search(Navbar()).onKeyPress({ key: 'Enter' });
      assert.equal(fixture.events.length, 1);
      checkedPath(fixture.events[0], matchSearch, 'query', term);
    });
    await check('SideMenu search ' + JSON.stringify(term), () => {
      const fixture = searchFixture(term, true);
      const SideMenu = load('components/ui/SideMenu.tsx', fixture.overrides).SideMenu;
      const input = search(SideMenu());
      input.onKeyPress({ key: 'Enter' });
      assert.equal(fixture.events[0], 'toggle');
      assert.equal(fixture.events.length, 2);
      checkedPath(fixture.events[1], matchSearch, 'query', term);
      // The click target invokes the same search handler and closes the menu first.
      find(input.endAdornment, node => node.type === 'IconButton').props.onClick();
      assert.equal(fixture.events[2], 'toggle');
      checkedPath(fixture.events[3], matchSearch, 'query', term);
    });
  }
  await check('Blank search and non-Enter key do not navigate', () => {
    const nav = searchFixture('   ', true);
    search(load('components/ui/Navbar.tsx', nav.overrides).Navbar()).onKeyPress({ key: 'Enter' });
    assert.deepEqual(nav.events, []);
    const side = searchFixture('camiseta', true);
    search(load('components/ui/SideMenu.tsx', side.overrides).SideMenu()).onKeyPress({ key: 'a' });
    assert.deepEqual(side.events, []);
    const blank = searchFixture('   ', true);
    search(load('components/ui/SideMenu.tsx', blank.overrides).SideMenu()).onKeyPress({ key: 'Enter' });
    assert.deepEqual(blank.events, []);
  });
  await check('Static menu destination and close behavior unchanged', () => {
    const fixture = searchFixture('', true, true);
    menuItem(load('components/ui/SideMenu.tsx', fixture.overrides).SideMenu(), 'Mis Ordenes').onClick();
    assert.deepEqual(fixture.events, ['toggle', '/orders/history']);
  });
  for (const slug of slugCases) {
    await check('Product create route ' + JSON.stringify(slug), async () => {
      const form = { title: 'Fixture product', slug, tags: [], images: ['fixture.png'] };
      const apiCalls = [], routes = [];
      const overrides = {
        'next/router': { useRouter: () => ({ replace: url => routes.push(url) }) },
        'react-hook-form': { useForm: () => ({
          register: () => ({}), handleSubmit: callback => callback,
          formState: { errors: {} }, getValues: key => form[key], setValue: () => {}, watch: () => {},
        }) },
        '../../../api': { tesloApi: async options => { apiCalls.push(options); return { data: {} }; } },
        '../../../database': { dbProducts: { getProductBySlug: async value => value === slug ? form : null } },
        '../../../models': { Product: function Product() {} },
      };
      const productPage = load('pages/admin/products/[slug].tsx', overrides);
      const submit = find(productPage.default({ product: form }), node => node.type === 'form').props.onSubmit;
      await submit(form);
      assert.deepEqual(apiCalls, [{ url: '/admin/products', method: 'POST', data: form }]);
      assert.equal(routes.length, 1);
      checkedPath(routes[0], matchProduct, 'slug', slug);
      const result = await productPage.getServerSideProps({ req: adminReq, query: { slug: matchProduct(new URL(routes[0], origin).pathname).slug } });
      assert.equal(result.props.product, form);
      const existing = { ...form, _id: 'fixture-id' };
      await submit(existing);
      assert.deepEqual(apiCalls[1], { url: '/admin/products', method: 'PUT', data: existing });
      assert.equal(routes.length, 1, 'Editing an existing product must not redirect');
    });
  }
  await check('Search SSR receives decoded term unchanged', async () => {
    const term = searchCases[3];
    const fixture = searchFixture(term, true);
    search(load('components/ui/Navbar.tsx', fixture.overrides).Navbar()).onKeyPress({ key: 'Enter' });
    const match = matchSearch(new URL(fixture.events[0], origin).pathname);
    assert.ok(match, 'Search route must match');
    const received = [];
    const product = { title: 'Fixture match' };
    const page = load('pages/search/[query].tsx', {
      '../../database': { dbProducts: { getProductsByTerm: async value => { received.push(value); return [product]; } } },
    });
    const result = await page.getServerSideProps({ params: match });
    assert.deepEqual(received, [term]);
    assert.deepEqual(result.props, { products: [product], foundProducts: true, query: term });
  });
  await check('Login callback survives query, fragment and existing URI escapes', async () => {
    const destination = '/search/caf%C3%A9%20azul?sort=precio&stock=1#detalle';
    const fixture = searchFixture('', true, false, destination);
    menuItem(load('components/ui/SideMenu.tsx', fixture.overrides).SideMenu(), 'Ingresar').onClick();
    assert.equal(fixture.events[0], 'toggle');
    const loginUrl = new URL(fixture.events[1], origin);
    assert.equal(loginUrl.pathname, '/auth/login');
    assert.deepEqual([...loginUrl.searchParams.keys()], ['p']);
    assert.equal(loginUrl.hash, '');
    assert.equal(loginUrl.searchParams.get('p'), destination);
    const router = { query: { p: loginUrl.searchParams.get('p') } };
    const authOverrides = { 'next/router': { useRouter: () => router } };
    const login = load('pages/auth/login.tsx', authOverrides);
    const registerUrl = new URL(find(login.default(), node => node.type === 'Link' && node.props.component === 'NextLink').props.href, origin);
    assert.equal(registerUrl.pathname, '/auth/register');
    assert.deepEqual([...registerUrl.searchParams.keys()], ['p']);
    assert.equal(registerUrl.hash, '');
    assert.equal(registerUrl.searchParams.get('p'), destination);
    router.query.p = registerUrl.searchParams.get('p');
    const register = load('pages/auth/register.tsx', authOverrides);
    const reloginUrl = new URL(find(register.default(), node => node.type === 'Link' && node.props.component === 'NextLink').props.href, origin);
    assert.equal(reloginUrl.pathname, '/auth/login');
    assert.deepEqual([...reloginUrl.searchParams.keys()], ['p']);
    assert.equal(reloginUrl.hash, '');
    assert.equal(reloginUrl.searchParams.get('p'), destination);
    assert.equal((await login.getServerSideProps({ req: {}, query: { p: destination } })).redirect.destination, destination);
    assert.equal((await register.getServerSideProps({ req: {}, query: { p: destination } })).redirect.destination, destination);
    router.query = {};
    assert.equal(find(login.default(), node => node.type === 'Link' && node.props.component === 'NextLink').props.href, '/auth/register');
    assert.equal(find(register.default(), node => node.type === 'Link' && node.props.component === 'NextLink').props.href, '/auth/login');
  });
  const validReturns = [
    '/', '/cart', '/checkout/address',
    '/orders/history?paid=1#detalle',
    '/search/caf%C3%A9%20azul?sort=precio&stock=1#detalle',
    '/search/café?filtro=rojo#niño',
    '/search/caf%C3%A9%2Fni%C3%B1o%3Fx%3D1%23talle%2650%25?source=https%3A%2F%2Fexample.invalid#talle',
    '/search/%5C%2F%25', '/cart?', '/cart#',
  ];
  const invalidReturns = [
    undefined, null, 42, [], ['/cart'], ['/cart', '/orders/history'],
    '', 'cart', 'https://other.invalid/return', '//other.invalid/return',
    '/\\other.invalid', '/\t/other.invalid', '/a\r\nb',
    '/a/..//other.invalid', '/%2fother.invalid', '/%252fother.invalid',
    '/%255cother.invalid', '/%25%32%66other.invalid', '/%0a/other.invalid',
    '/%2e%2e/%2fother.invalid', '/search/%ZZ',
    '/%0a/internal.invalid/path', '/search/%00', '/a\u0085b',
    '/auth/login?p=%2Fcart', '/auth/register#form', '/%61uth/login/',
  ];
  const returnCases = validReturns.map(value => [value, value]).concat(invalidReturns.map(value => [value, '/']));
  const returnRouter = { query: {} };
  let session = { user: 'synthetic' };
  const returnOverrides = {
    'next/router': { useRouter: () => returnRouter },
    'next-auth/react': { getSession: async () => session },
  };
  for (const [file, otherPage] of [
    ['pages/auth/login.tsx', '/auth/register'],
    ['pages/auth/register.tsx', '/auth/login'],
  ]) {
    const page = load(file, returnOverrides);
    for (const [value, expected] of returnCases) {
      await check(file + ' safe return ' + JSON.stringify(value), async () => {
        returnRouter.query = value === undefined ? {} : { p: value };
        const result = await page.getServerSideProps({ req: {}, query: returnRouter.query });
        assert.deepEqual(result, { redirect: { destination: expected, permanent: false } });
        assert.equal(new URL(result.redirect.destination, origin).origin, origin);
        const target = new URL(find(page.default(), node => node.type === 'Link' && node.props.component === 'NextLink').props.href, origin);
        assert.equal(target.origin, origin);
        assert.equal(target.pathname, otherPage);
        assert.equal(target.searchParams.get('p'), value ? expected : null);
      });
    }
    await check(file + ' unauthenticated visitor still sees form', async () => {
      session = null;
      returnRouter.query = { p: 'https://other.invalid/return' };
      try {
        assert.deepEqual(await page.getServerSideProps({ req: {}, query: returnRouter.query }), { props: {} });
        const target = new URL(find(page.default(), node => node.type === 'Link' && node.props.component === 'NextLink').props.href, origin);
        assert.equal(target.pathname, otherPage);
        assert.equal(target.searchParams.get('p'), '/');
      } finally { session = { user: 'synthetic' }; }
    });
  }
  await check('SideMenu login uses safe fallback for an invalid current route', () => {
    const fixture = searchFixture('', true, false, '//other.invalid/return');
    menuItem(load('components/ui/SideMenu.tsx', fixture.overrides).SideMenu(), 'Ingresar').onClick();
    assert.equal(fixture.events[0], 'toggle');
    const target = new URL(fixture.events[1], origin);
    assert.equal(target.pathname, '/auth/login');
    assert.equal(target.searchParams.get('p'), '/');
  });
  await check('admin product grid carries slug into both detail links', () => {
    const fixture = { _id: 'fixture-product', slug: 'kdfer-synthetic-product', title: 'Synthetic', images: ['https://example.invalid/fixture.png'] };
    const page = load('pages/admin/products.tsx', {
      swr: () => ({ data: [fixture] }),
      '@mui/x-data-grid': { DataGrid: 'DataGrid' },
    });
    const grid = find(page.default(), node => node.type === 'DataGrid');
    const row = grid.props.rows[0];
    assert.equal(row.slug, fixture.slug);
    const imageLink = grid.props.columns.find(c => c.field === 'img').renderCell({ row });
    assert.equal(imageLink.props.href, '/product/' + fixture.slug);
    const editLink = grid.props.columns.find(c => c.field === 'title').renderCell({ row });
    assert.equal(editLink.props.component, 'NextLink');
    assert.equal(editLink.props.href, '/admin/products/' + fixture.slug);
  });
  console.log('Routing regression: ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
