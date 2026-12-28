'use strict';
// Real Axios Node/browser adapters with an exclusively local synthetic HTTP server.
// Browser QA is opt-in on a machine with its own Playwright/Chromium installation.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const mail = 'synthetic@example.invalid', password = 'fixture-password-only';
const user = { email: mail, name: 'Synthetic', role: 'client' };
const responseUser = { token: 'synthetic-session', user };
const order = { orderItems: [{ _id: '000000000000000000000001', quantity: 1, size: 'M' }], total: 42, isPaid: false };
const savedOrder = { ...order, _id: '000000000000000000000002' };
const product = { _id: '000000000000000000000001', slug: 'synthetic', price: 42, images: ['fixture-a', 'fixture-b'] };
const events = [];
const errors = [];
let sinkHits = 0, redirectPayPal = false;
function transpile(file) {
  return ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
}
function load(file, deps = {}) {
  const fixtureModule = { exports: {} };
  new Function('require', 'module', 'exports', transpile(file))(id => {
    assert.ok(Object.hasOwn(deps, id), 'Unexpected import in local fixture: ' + id); return deps[id];
  }, fixtureModule, fixtureModule.exports);
  return fixtureModule.exports;
}
function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); }
async function readBody(req) {
  const parts = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; assert.ok(size < 1024 * 1024, 'Fixture body limit'); parts.push(chunk); }
  return Buffer.concat(parts).toString('utf8');
}
async function serve(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'token=synthetic-session; Path=/; SameSite=Lax' });
    return res.end('<!doctype html><html><body><script src="/fixture-axios.js"></script><script src="/fixture-teslo.js"></script></body></html>');
  }
  if (url.pathname === '/fixture-axios.js') {
    const file = path.join(path.dirname(require.resolve('axios/package.json')), 'dist', 'axios.min.js');
    res.writeHead(200, { 'content-type': 'application/javascript' }); return res.end(fs.readFileSync(file));
  }
  if (url.pathname === '/fixture-teslo.js') {
    const code = `(function(){const module={exports:{}};const exports=module.exports;function require(id){if(id==='axios')return window.axios;throw Error('Unexpected import');}${transpile('api/tesloApi.ts')}window.tesloApi=module.exports.default;})();`;
    res.writeHead(200, { 'content-type': 'application/javascript' }); return res.end(code);
  }
  if (url.pathname === '/sink') { sinkHits++; return json(res, 200, { unexpected: true }); }
  if (url.pathname === '/redirect' || (redirectPayPal && url.pathname === '/v1/oauth2/token')) {
    res.writeHead(302, { Location: '/sink' }); return res.end();
  }
  const raw = await readBody(req);
  const contentType = req.headers['content-type'] || '';
  const body = raw && contentType.includes('application/json') ? JSON.parse(raw) : raw;
  events.push({ path: url.pathname, method: req.method });
  switch (url.pathname) {
    case '/api/user/login':
      assert.equal(req.method, 'POST'); assert.deepEqual(body, { email: mail, password }); return json(res, 200, responseUser);
    case '/api/user/register':
      assert.equal(req.method, 'POST'); assert.deepEqual(body, { name: user.name, email: mail, password }); return json(res, 200, responseUser);
    case '/api/user/validate-token':
      assert.equal(req.method, 'GET'); assert.match(req.headers.cookie || '', /(?:^|;\s*)token=synthetic-session(?:;|$)/); return json(res, 200, responseUser);
    case '/api/orders':
      assert.equal(req.method, 'POST'); assert.deepEqual(body, order); return json(res, 201, savedOrder);
    case '/api/orders/pay':
      assert.equal(req.method, 'POST'); assert.deepEqual(body, { orderId: savedOrder._id, transactionId: 'SYNTHETICPAYMENT' }); return json(res, 200, { message: 'Orden pagada' });
    case '/api/admin/products':
      assert.equal(req.method, 'PUT'); assert.deepEqual(body, product); return json(res, 200, product);
    case '/api/admin/users':
      assert.equal(req.method, 'PUT'); assert.deepEqual(body, { userId: savedOrder._id, role: 'SEO' }); return json(res, 200, { message: 'Usuario actualizado' });
    case '/api/admin/upload':
      assert.equal(req.method, 'POST'); assert.match(contentType, /^multipart\/form-data;.*boundary=/i);
      assert.match(raw, /name="file"; filename="fixture\.txt"/); assert.match(raw, /synthetic-upload-bytes/);
      return json(res, 200, { message: 'https://example.invalid/synthetic-image' });
    case '/api/rejected': return json(res, 400, { message: 'Synthetic validation error' });
    case '/v1/oauth2/token':
      assert.equal(req.method, 'POST'); assert.equal(raw, 'grant_type=client_credentials');
      assert.equal(req.headers.authorization, 'Basic ' + Buffer.from('synthetic-client:synthetic-secret').toString('base64'));
      return json(res, 200, { access_token: 'synthetic-provider-token' });
    case '/v2/checkout/orders/SYNTHETICPAYMENT':
      assert.equal(req.method, 'GET'); assert.equal(req.headers.authorization, 'Bearer synthetic-provider-token');
      return json(res, 200, { id: 'SYNTHETICPAYMENT', status: 'COMPLETED', purchase_units: [{ amount: { value: '42.00' } }] });
    default: return json(res, 404, { message: 'Unexpected fixture path' });
  }
}
const server = http.createServer((req, res) => serve(req, res).catch(error => {
  errors.push(error.message); if (!res.headersSent) json(res, 500, { message: 'Fixture assertion failed' }); else res.end();
}));
async function run() {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port, origin = `http://127.0.0.1:${port}`;
  process.env.KDFER_TEST_MONGO_PORT = String(port); process.env.KDFER_TEST_AUTH_PORT = '';
  require('../scripts/qa-network-guard.cjs');
  const axios = require('axios');
  const teslo = load('api/tesloApi.ts', { axios }).default;
  assert.equal(teslo.defaults.baseURL, '/api');
  // Node has no browser location; use only the explicit fixture origin with the same /api prefix.
  teslo.defaults.baseURL = origin + '/api'; teslo.defaults.proxy = false;
  assert.deepEqual((await teslo.post('/user/login', { email: mail, password })).data, responseUser);
  assert.deepEqual((await teslo.post('/user/register', { name: user.name, email: mail, password })).data, responseUser);
  assert.deepEqual((await teslo.get('/user/validate-token', { headers: { Cookie: 'token=synthetic-session' } })).data, responseUser);
  const created = await teslo.post('/orders', order); assert.equal(created.status, 201); assert.deepEqual(created.data, savedOrder);
  assert.deepEqual((await teslo({ method: 'put', url: '/admin/products', data: product })).data, product);
  assert.deepEqual((await teslo.put('/admin/users', { userId: savedOrder._id, role: 'SEO' })).data, { message: 'Usuario actualizado' });
  assert.deepEqual((await teslo.post('/orders/pay', { orderId: savedOrder._id, transactionId: 'SYNTHETICPAYMENT' })).data, { message: 'Orden pagada' });
  await assert.rejects(teslo.post('/rejected', {}), error => axios.isAxiosError(error) && error.response.status === 400 && error.response.data.message === 'Synthetic validation error');
  console.log('PASS Axios real Node adapter relative API contract, JSON, cookie header, status and AxiosError response');
  await assert.rejects(axios.get(origin + '/redirect', { maxRedirects: 0, proxy: false, timeout: 2000 }), error => axios.isAxiosError(error) && error.response.status === 302);
  assert.equal(sinkHits, 0);
  const { fetchPayPalOrder } = load('utils/paypalPayment.ts');
  const canonical = 'https://api-m.sandbox.paypal.com';
  const config = { oauthUrl: canonical + '/v1/oauth2/token', ordersUrl: canonical + '/v2/checkout/orders', clientId: 'synthetic-client', secret: 'synthetic-secret' };
  // Preserve the actual helper's exact canonical URL/options while routing transport only to the local fixture.
  const transport = {
    post(url, body, options) { assert.equal(url, config.oauthUrl); assert.equal(options.maxRedirects, 0); return axios.post(origin + new URL(url).pathname, body, { ...options, proxy: false }); },
    get(url, options) { assert.equal(url, config.ordersUrl + '/SYNTHETICPAYMENT'); assert.equal(options.maxRedirects, 0); return axios.get(origin + new URL(url).pathname, { ...options, proxy: false }); },
  };
  assert.deepEqual(await fetchPayPalOrder(transport, config, 'SYNTHETICPAYMENT'), { id: 'SYNTHETICPAYMENT', status: 'COMPLETED', purchase_units: [{ amount: { value: '42.00' } }] });
  redirectPayPal = true;
  await assert.rejects(fetchPayPalOrder(transport, config, 'SYNTHETICPAYMENT'), error => axios.isAxiosError(error) && error.response.status === 302);
  assert.equal(sinkHits, 0); redirectPayPal = false;
  console.log('PASS Axios actual PayPal Node adapter form body/auth headers/response and no redirects (loopback only)');
  if (process.env.KDFER_AXIOS_BROWSER === '1') {
    assert.ok(process.env.KDFER_PLAYWRIGHT_ROOT, 'Explicit Playwright package folder required');
    const { chromium } = require(path.join(process.env.KDFER_PLAYWRIGHT_ROOT, 'playwright'));
    const browser = await chromium.launch({ headless: true, ...(process.env.KDFER_CHROMIUM ? { executablePath: process.env.KDFER_CHROMIUM } : {}),
      args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' }); let blocked = 0;
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (blocked++, route.abort('blockedbyclient')));
      const page = await context.newPage(); const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.goto(origin + '/');
      const result = await page.evaluate(async ({ mail, password, user, order, savedOrder, product }) => {
        const client = window.tesloApi, axios = window.axios;
        if (!client || !axios || client.defaults.baseURL !== '/api') throw Error('Actual browser Axios/tesloApi not loaded');
        function eq(actual, expected) { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error('Browser fixture response mismatch'); }
        const expected = { token: 'synthetic-session', user };
        eq((await client.post('/user/login', { email: mail, password })).data, expected);
        eq((await client.post('/user/register', { name: user.name, email: mail, password })).data, expected);
        eq((await client.get('/user/validate-token')).data, expected);
        const created = await client.post('/orders', order); eq(created.status, 201); eq(created.data, savedOrder);
        eq((await client({ method: 'put', url: '/admin/products', data: product })).data, product);
        eq((await client.put('/admin/users', { userId: savedOrder._id, role: 'SEO' })).data, { message: 'Usuario actualizado' });
        eq((await client.post('/orders/pay', { orderId: savedOrder._id, transactionId: 'SYNTHETICPAYMENT' })).data, { message: 'Orden pagada' });
        const form = new FormData(); form.append('file', new Blob(['synthetic-upload-bytes'], { type: 'text/plain' }), 'fixture.txt');
        eq((await client.post('/admin/upload', form)).data, { message: 'https://example.invalid/synthetic-image' });
        let rejected = false;
        try { await client.post('/rejected', {}); } catch (error) { rejected = axios.isAxiosError(error) && error.response.status === 400 && error.response.data.message === 'Synthetic validation error'; }
        if (!rejected) throw Error('Browser AxiosError contract changed');
        return { version: axios.VERSION, passed: 9 };
      }, { mail, password, user, order, savedOrder, product });
      assert.deepEqual(pageErrors, []); assert.equal(result.passed, 9);
      console.log('PASS Axios actual browser adapter ' + result.version + ': 9 API contracts (same-origin cookie and multipart upload); external blocked ' + blocked);
    } finally { await browser.close(); }
  }
  assert.deepEqual(errors, []); assert.equal(sinkHits, 0); assert.ok(events.length >= 10);
}
run().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
});