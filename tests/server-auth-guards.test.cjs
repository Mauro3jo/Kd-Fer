'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const secret = 'synthetic-test-only-server-guard-secret';
process.env.NEXTAUTH_SECRET = secret;
process.env.NEXTAUTH_URL = 'http://127.0.0.1:9';
process.env.CLOUDINARY_URL = '';
const { encode, getToken } = require('next-auth/jwt');
const cookie = 'next-auth.session-token';
const id = '507f1f77bcf86cd799439011';
const slug = 'caf\u00e9/azul?x=1';
const events = [];
const order = { _id: id, user: id };
const product = { _id: id, slug, images: [] };
const database = {
  db: {
    async connect() { events.push('db.connect'); },
    async disconnect() { events.push('db.disconnect'); },
  },
  dbOrders: { async getOrderById(value) { events.push(['order.read', value]); return order; } },
  dbProducts: { async getProductBySlug(value) { events.push(['product.read', value]); return product; } },
  SHOP_CONSTANTS: { validGenders: ['men', 'women', 'kid', 'unisex'] },
};
const query = () => ({
  sort() { return this; }, select() { return this; }, populate() { return this; },
  async lean() { return []; },
});
class Product {
  constructor() { events.push('model.new'); this.images = []; }
  static find() { events.push('product.find'); return query(); }
  static async countDocuments(filter) { events.push(['product.count', filter]); return filter.inStock === 0 ? 2 : filter.inStock ? 4 : 8; }
}
const models = { Product, Order: { find: query, countDocuments: async filter => { events.push(['order.count', filter]); return filter.isPaid ? 3 : 5; } }, User: { find: query, countDocuments: async filter => { events.push(['user.count', filter]); return 6; } } };
const formidable = { IncomingForm: class {
  parse(_req, callback) {
    events.push('multipart.parse');
    callback(null, {}, { file: { filepath: 'synthetic-unused-file' } });
  }
} };
const cloudinary = { v2: { config() {}, uploader: {
  async upload() { events.push('cloudinary.upload'); return { secure_url: 'https://example.invalid/fixture' }; },
} } };
const uiFixture = new Proxy({}, { get: (_, name) => String(name) });
function load(file) {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const fixtureModule = { exports: {} };
  function fixtureRequire(request) {
    if (request.endsWith('/utils/serverAuth')) return load('utils/serverAuth.ts');
    if (request.endsWith('/database')) return database;
    if (request.endsWith('/models')) return models;
    if (request.endsWith('/utils')) return { countries: [] };
    if (request.endsWith('/api') || request.includes('/components/') || request.endsWith('/context')) return uiFixture;
    if (request === 'next-auth/jwt') return { getToken };
    if (request === 'mongoose') return require('mongoose');
    if (request === 'formidable') return formidable;
    if (request === 'cloudinary') return cloudinary;
    if (request === 'fs') return fs;
    if (request === 'react' || request === 'react/jsx-runtime' || request.startsWith('@mui/') ||
        ['swr', 'next/link', 'next/router', 'react-hook-form', 'js-cookie'].includes(request)) return uiFixture;
    throw new Error('Unexpected dependency in isolated server guard test: ' + request);
  }
  vm.runInThisContext('(function(require,module,exports){\n' + outputText + '\n})', { filename: file })(
    fixtureRequire, fixtureModule, fixtureModule.exports);
  return fixtureModule.exports;
}
function request(token, method = 'GET', { authorization, denyBody = false } = {}) {
  const req = { method, cookies: token ? { [cookie]: token } : {}, headers: { authorization } };
  // An untrusted middleware-looking header must never constitute authorization.
  req.headers['x-fixture-middleware'] = 'synthetic-untrusted-header';
  if (denyBody) Object.defineProperty(req, 'body', {
    get() { events.push('body.read'); throw new Error('Unauthorized body accessed'); },
  });
  return req;
}
async function callApi(handler, req) {
  const response = { code: 200, data: undefined,
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; return this; },
  };
  await handler(req, response);
  return response;
}
function expectRedirect(result, destination, returnPath) {
  assert.ok(result.redirect, 'Expected a server-side redirect');
  assert.equal(result.redirect.permanent, false);
  const url = new URL(result.redirect.destination, 'https://example.invalid');
  assert.equal(url.origin, 'https://example.invalid');
  assert.equal(url.pathname, destination);
  if (returnPath !== undefined) {
    assert.deepEqual([...url.searchParams.keys()], ['p']);
    assert.equal(url.searchParams.get('p'), returnPath);
  }
}
const apiRoutes = [
  ['dashboard', 'GET'], ['orders', 'GET'], ['products', 'GET'], ['products', 'PUT'], ['products', 'POST'],
  ['upload', 'POST'], ['users', 'GET'], ['users', 'PUT'],
];
const pageRoutes = [
  { file: 'pages/admin/index.tsx', p: '/admin' },
  { file: 'pages/admin/orders.tsx', p: '/admin/orders' },
  { file: 'pages/admin/orders/[id].tsx', p: '/admin/orders/' + id, query: { id }, data: { order } },
  { file: 'pages/admin/products.tsx', p: '/admin/products' },
  { file: 'pages/admin/products/[slug].tsx', p: '/admin/products/' + encodeURIComponent(slug), query: { slug }, data: { product } },
  { file: 'pages/admin/users.tsx', p: '/admin/users' },
  { file: 'pages/checkout/address.tsx', p: '/checkout/address', checkout: true },
  { file: 'pages/checkout/summary.tsx', p: '/checkout/summary', checkout: true },
];
let passed = 0, failed = 0;
async function check(name, operation) {
  events.length = 0;
  try { await operation(); passed++; console.log('PASS ' + name); }
  catch (err) { failed++; console.error('FAIL ' + name + ': ' + err.message); }
}

async function run() {
  const token = role => encode({ token: { user: { _id: id, role } }, secret, maxAge: 3600 });
  const [admin, superUser, seo, client, unknown, malformedRole, missingUser, expired, wrongSecret] = await Promise.all([
    token('admin'), token('super-user'), token('SEO'), token('client'), token('unknown'), token(['admin']),
    encode({ token: {}, secret, maxAge: 3600 }),
    encode({ token: { user: { role: 'admin' } }, secret, maxAge: -60 }),
    encode({ token: { user: { role: 'admin' } }, secret: 'different-test-secret', maxAge: 3600 }),
  ]);
  const denied = [
    ['anonymous', null], ['client role', client], ['unknown role', unknown],
    ['malformed role', malformedRole], ['missing user', missingUser], ['expired', expired],
    ['wrong secret', wrongSecret], ['malformed cookie', 'not-a-session'],
  ];

  for (const [name, method] of apiRoutes) {
    for (const [reason, auth] of denied) {
      await check('API ' + name + ' ' + method + ' denies ' + reason + ' before side effects', async () => {
        const handler = load('pages/api/admin/' + name + '.ts').default;
        const response = await callApi(handler, request(auth, method, { denyBody: true }));
        assert.equal(response.code, 401);
        assert.deepEqual(response.data, { message: 'No autorizado' });
        assert.deepEqual(events, []);
      });
    }
  }
  for (const [name, method] of apiRoutes.filter(([, method]) => method === 'GET' || method === 'POST').filter(([name, method]) => name !== 'products' || method === 'GET')) {
    for (const [role, auth] of [['admin', admin], ['super-user', superUser], ['SEO', seo]]) {
      await check('API ' + name + ' ' + method + ' preserves role ' + role, async () => {
        const response = await callApi(load('pages/api/admin/' + name + '.ts').default, request(auth, method));
        assert.equal(response.code, 200);
        assert.ok(events.includes(name === 'upload' ? 'cloudinary.upload' : 'db.connect'));
        if (name === 'dashboard') {
          assert.deepEqual(events.filter(event => Array.isArray(event) && event[0].endsWith('.count')), [
            ['order.count', {}], ['order.count', { isPaid: true }],
            ['user.count', { role: 'client' }], ['product.count', {}],
            ['product.count', { inStock: 0 }], ['product.count', { inStock: { $lte: 10 } }],
          ]);
          assert.deepEqual(response.data, { numberOfOrders: 5, paidOrders: 3, numberOfClients: 6,
            numberOfProducts: 8, productsWithNoInventory: 2, lowInventory: 4, notPaidOrders: 2 });
        }
      });
    }
  }
  await check('API malformed Bearer fails closed', async () => {
    const response = await callApi(load('pages/api/admin/users.ts').default, request(null, 'GET', { authorization: 'Bearer %ZZ' }));
    assert.equal(response.code, 401); assert.deepEqual(response.data, { message: 'No autorizado' }); assert.deepEqual(events, []);
  });
  await check('API valid Bearer retains access', async () => {
    const response = await callApi(load('pages/api/admin/users.ts').default, request(null, 'GET', { authorization: 'Bearer ' + admin }));
    assert.equal(response.code, 200); assert.ok(events.includes('db.connect'));
  });
  await check('API missing secret fails closed', async () => {
    delete process.env.NEXTAUTH_SECRET;
    try {
      const response = await callApi(load('pages/api/admin/users.ts').default, request(admin));
      assert.equal(response.code, 401); assert.deepEqual(events, []);
    } finally { process.env.NEXTAUTH_SECRET = secret; }
  });
  for (const route of pageRoutes) {
    const ctx = auth => ({ req: request(auth), query: route.query || {}, params: route.query || {} });
    for (const [label, auth] of [['anonymous', null], ['expired', expired], ['wrong secret', wrongSecret], ['malformed cookie', 'not-a-session']]) {
      await check('SSR ' + route.file + ' denies ' + label + ' before data', async () => {
        const page = load(route.file);
        assert.equal(typeof page.getServerSideProps, 'function', 'Protected page must have server auth');
        expectRedirect(await page.getServerSideProps(ctx(auth)), '/auth/login', route.p);
        assert.deepEqual(events, []);
      });
    }
    if (route.checkout) {
      for (const [label, auth] of [['client', client], ['admin', admin], ['super-user', superUser], ['SEO', seo], ['unknown', unknown]]) {
        await check('SSR ' + route.file + ' preserves valid ' + label + ' session', async () => {
          assert.deepEqual(await load(route.file).getServerSideProps(ctx(auth)), { props: {} });
          assert.deepEqual(events, []);
        });
      }
    } else {
      for (const [label, auth] of [['client', client], ['super-user', superUser], ['SEO', seo], ['unknown', unknown], ['missing user', missingUser], ['malformed role', malformedRole]]) {
        await check('SSR ' + route.file + ' denies role ' + label + ' before data', async () => {
          expectRedirect(await load(route.file).getServerSideProps(ctx(auth)), '/');
          assert.deepEqual(events, []);
        });
      }
      await check('SSR ' + route.file + ' preserves admin props', async () => {
        assert.deepEqual(await load(route.file).getServerSideProps(ctx(admin)), { props: route.data || {} });
        if (route.data && route.data.order) assert.deepEqual(events, [['order.read', id]]);
        else if (route.data && route.data.product) assert.deepEqual(events, [['product.read', slug]]);
        else assert.deepEqual(events, []);
      });
    }
  }
  await check('SSR product create is guarded before model construction', async () => {
    const page = load('pages/admin/products/[slug].tsx');
    expectRedirect(await page.getServerSideProps({ req: request(client), query: { slug: 'new' } }), '/');
    assert.deepEqual(events, []);
    const result = await page.getServerSideProps({ req: request(admin), query: { slug: 'new' } });
    assert.deepEqual(result.props.product.images, ['img1.jpg', 'img2.jpg']);
    assert.deepEqual(events, ['model.new']);
  });
  await check('SSR malformed detail parameters retain an internal return path', async () => {
    const orders = load('pages/admin/orders/[id].tsx');
    for (const value of [[], ['a', 'b'], {}, '..', '.', '\ud800']) {
      expectRedirect(await orders.getServerSideProps({ req: request(null), query: { id: value } }),
        '/auth/login', '/admin/orders');
    }
    const hostile = '//outside.invalid/?x=1';
    const products = load('pages/admin/products/[slug].tsx');
    expectRedirect(await products.getServerSideProps({ req: request(null), query: { slug: hostile } }),
      '/auth/login', '/admin/products/' + encodeURIComponent(hostile));
    assert.deepEqual(events, []);
  });
  console.log('Server guards: ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
}
run().catch(err => { console.error(err.message); process.exitCode = 1; });