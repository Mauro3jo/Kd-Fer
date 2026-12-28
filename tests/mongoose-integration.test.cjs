'use strict';
// Real Mongo integration exclusively against an explicitly designated synthetic loopback fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
assert.equal(process.env.KDFER_QA_BUILD, '1', 'Synthetic Mongo QA opt-in required');
const port = Number(process.env.KDFER_QA_MONGO_PORT);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Explicit loopback fixture port required');
assert.ok(!fs.readdirSync(root).some(name => /^(\.env|env\.)/i.test(name)), 'No application environment files');
assert.equal(fs.existsSync(path.join(root, 'database/seed-data.ts')), false, 'Exclude real seed data');
const dbName = 'kdfer_mongooseqa_' + crypto.randomBytes(8).toString('hex');
const auth = process.env.KDFER_QA_MONGO_AUTH === '1';
const authPrefix = auth ? 'synthetic-mongo-user:synthetic-mongo-password@' : '';
const uri = `mongodb://${authPrefix}127.0.0.1:${port}/${dbName}${auth ? '?authSource=admin' : ''}`;
Object.assign(process.env, {
  KDFER_TEST_MONGO_PORT: String(port), KDFER_TEST_AUTH_PORT: '', NODE_ENV: 'production', MONGO_URL: uri,
  HOST_NAME: 'http://127.0.0.1:9/', NEXTAUTH_SECRET: 'synthetic-mongoose-integration-auth-secret',
  NEXTAUTH_URL: 'http://127.0.0.1:9', JWT_SECRET_SEED: 'synthetic-mongoose-integration-jwt-secret',
  NEXT_PUBLIC_TAX_RATE: '0.21', CLOUDINARY_URL: 'cloudinary://synthetic-key:synthetic-secret@synthetic-cloud',
  NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'synthetic-paypal-client', PAYPAL_SECRET: 'synthetic-paypal-secret',
  PAYPAL_OAUTH_URL: 'https://api-m.sandbox.paypal.com/v1/oauth2/token',
  PAYPAL_ORDERS_URL: 'https://api-m.sandbox.paypal.com/v2/checkout/orders',
});
require('../scripts/qa-network-guard.cjs');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { encode, getToken } = require('next-auth/jwt');
const cookieName = 'next-auth.session-token';
const secret = process.env.NEXTAUTH_SECRET;
const TX = 'FIXTUREPAYMENT123';
const paymentCalls = [];
let cloudinaryCalls = 0;
const paymentHttp = {
  async post(url, body, options) {
    assert.equal(url, 'https://api-m.sandbox.paypal.com/v1/oauth2/token');
    assert.equal(body.get('grant_type'), 'client_credentials');
    assert.equal(options.maxRedirects, 0); paymentCalls.push('post');
    return { data: { access_token: 'synthetic-token' } };
  },
  async get(url, options) {
    assert.equal(url, 'https://api-m.sandbox.paypal.com/v2/checkout/orders/' + TX);
    assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
    assert.equal(options.maxRedirects, 0); paymentCalls.push('get');
    return { data: { id: TX, status: 'COMPLETED', purchase_units: [{ amount: { value: '121.00' } }] } };
  },
};
// Only external SDKs and the HTTP self-fetch boundary are replaced. Models, queries, API handlers,
// validators, JWT encryption and payment logic are the actual repository code and actual driver.
const originalLoad = Module._load;
const originalTs = require.extensions['.ts'];
const appFiles = new Set(['pages/api/orders/pay.ts', 'pages/api/orders/index.ts', 'pages/api/admin/products.ts']
  .map(file => path.join(root, file)));
Module._load = function (request, parent, isMain) {
  if (request === './seed-data' && parent?.filename === path.join(root, 'database/index.ts')) {
    return { initialData: { users: [], products: [] } };
  }
  if (appFiles.has(parent?.filename)) {
    if (request === 'next-auth/react') return { getSession: async ({ req }) => {
      const token = await getToken({ req, secret }); return token ? { user: token.user } : null;
    } };
    if (request === 'axios') return paymentHttp;
    if (request === 'cloudinary') return { v2: { config() {}, uploader: {
      async destroy() { cloudinaryCalls++; return { result: 'ok' }; },
    } } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
require.extensions['.ts'] = (fixtureModule, filename) => {
  assert.ok(filename.startsWith(root + path.sep) && !filename.includes(path.sep + 'node_modules' + path.sep));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  fixtureModule._compile(outputText, filename);
};
const { User, Product, Order } = require('../models');
const { db, dbUsers, dbOrders, dbProducts } = require('../database');
const handler = file => require(path.join(root, 'pages/api', file)).default;
const register = handler('user/register.ts'), login = handler('user/login.ts'), validateToken = handler('user/validate-token.ts');
const adminProducts = handler('admin/products.ts'), adminUsers = handler('admin/users.ts');
const adminOrders = handler('admin/orders.ts'), dashboard = handler('admin/dashboard.ts');
const products = handler('products/index.ts'), product = handler('products/[slug].ts'), search = handler('search/[q].ts');
const orders = handler('orders/index.ts'), pay = handler('orders/pay.ts');
let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log('PASS real Mongo ' + name); }
async function call(api, method, { body = {}, query = {}, token, legacyToken } = {}) {
  const request = { method, body, query, cookies: { ...(token ? { [cookieName]: token } : {}), ...(legacyToken ? { token: legacyToken } : {}) }, headers: {} };
  const response = { code: 200, data: undefined, status(code) { this.code = code; return this; },
    json(data) { this.data = JSON.parse(JSON.stringify(data)); return this; } };
  await api(request, response); return response;
}
const sign = (id, role) => encode({ token: { user: { _id: id, role } }, secret, maxAge: 3600 });
const pass = 'synthetic-local-login-password', email = 'synthetic-user@example.invalid';
const images = ['https://example.invalid/a.png', 'https://example.invalid/b.png'];
const catalog = { title: 'Synthetic Alpha Shirt', description: 'Synthetic fixture only', images, price: 42, inStock: 3,
  sizes: ['M'], slug: 'synthetic-alpha-shirt', tags: ['synthetic-alpha'], type: 'shirts', gender: 'men' };
async function run() {
  let userId, oauthId, productId, orderId, clientToken, oauthToken;
  const admin = await sign('000000000000000000000001', 'admin');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await Promise.all([User.init(), Product.init(), Order.init()]);
  const server = await mongoose.connection.db.admin().serverInfo();
  console.log('Mongo fixture versions: mongoose ' + mongoose.version + ', server ' + server.version + ', SCRAM ' + auth);
  await mongoose.disconnect();
  await check('registration/login/legacy JWT preserve DTO and password hash', async () => {
    const created = await call(register, 'POST', { body: { email, name: 'Synthetic user', password: pass, role: 'admin' } });
    assert.equal(created.code, 200); assert.deepEqual(created.data.user, { email, role: 'client', name: 'Synthetic user' });
    assert.ok(created.data.token); assert.equal(created.data.user.password, undefined);
    const duplicate = await call(register, 'POST', { body: { email, name: 'Synthetic user', password: pass } }); assert.equal(duplicate.code, 400);
    assert.equal((await call(login, 'POST', { body: { email, password: 'incorrect-synthetic-password' } })).code, 400);
    assert.equal((await call(login, 'POST', { body: { email: { $ne: null }, password: pass } })).code, 400);
    const logged = await call(login, 'POST', { body: { email, password: pass } }); assert.equal(logged.code, 200);
    assert.deepEqual((await call(validateToken, 'GET', { legacyToken: logged.data.token })).data.user, created.data.user);
    assert.equal((await call(validateToken, 'GET', { legacyToken: 'invalid' })).code, 401);
    const credentials = await dbUsers.checkUserEmailPassword(email, pass);
    assert.deepEqual(Object.keys(credentials).sort(), ['_id', 'email', 'name', 'role']); userId = String(credentials._id);
    assert.match(userId, /^[0-9a-f]{24}$/); clientToken = await sign(userId, 'client');
    await db.connect(); const persisted = await User.findById(userId).lean(); await db.disconnect();
    assert.notEqual(persisted.password, pass); assert.ok(bcrypt.compareSync(pass, persisted.password));
  });
  await check('OAuth user mapping and lookup preserve identity and default client role', async () => {
    const first = await dbUsers.oAUthToDbUser('synthetic-oauth@example.invalid', 'Synthetic oauth');
    const second = await dbUsers.oAUthToDbUser('synthetic-oauth@example.invalid', 'Different synthetic name');
    oauthId = String(first._id); oauthToken = await sign(oauthId, 'client');
    assert.equal(String(second._id), oauthId); assert.equal(second.role, 'client'); assert.equal(second.name, 'Synthetic oauth');
  });
  await check('admin product create/update, enum/ID validation, no cloud writes', async () => {
    assert.equal((await call(adminProducts, 'POST', { token: clientToken, body: catalog })).code, 401);
    const created = await call(adminProducts, 'POST', { token: admin, body: catalog }); assert.equal(created.code, 201);
    productId = created.data._id; assert.match(productId, /^[0-9a-f]{24}$/);
    assert.equal((await call(adminProducts, 'POST', { token: admin, body: catalog })).code, 400);
    assert.equal((await call(adminProducts, 'POST', { token: admin, body: { ...catalog, slug: 'invalid-null', gender: null } })).code, 400);
    assert.equal((await call(adminProducts, 'PUT', { token: admin, body: { ...catalog, _id: '123456789012' } })).code, 400);
    const updated = await call(adminProducts, 'PUT', { token: admin, body: { ...catalog, _id: productId.toUpperCase(), price: 100 } }); assert.equal(updated.code, 200);
    const second = await call(adminProducts, 'POST', { token: admin, body: { ...catalog, slug: 'synthetic-beta-shirt', title: 'Synthetic Beta Shirt', tags: ['synthetic-beta'], gender: 'women', inStock: 0 } });
    assert.equal(second.code, 201); assert.equal(cloudinaryCalls, 0);
  });
  await check('catalog lookup, projection, ordering, full-text index and serialized IDs', async () => {
    const list = await call(products, 'GET', { query: { gender: 'men' } }); assert.equal(list.code, 200); assert.equal(list.data.length, 1);
    assert.deepEqual(Object.keys(list.data[0]).sort(), ['images', 'inStock', 'price', 'slug', 'title']); assert.equal(list.data[0].price, 100);
    const detail = await call(product, 'GET', { query: { slug: catalog.slug } }); assert.equal(detail.code, 200); assert.equal(detail.data._id, productId);
    assert.equal((await call(product, 'GET', { query: { slug: 'missing' } })).code, 404);
    const result = await call(search, 'GET', { query: { q: 'Alpha' } }); assert.equal(result.code, 200); assert.equal(result.data.length, 1); assert.equal(result.data[0].slug, catalog.slug);
    const slugs = await dbProducts.getAllProductSlugs(); assert.deepEqual(slugs.map(x => x.slug).sort(), ['synthetic-alpha-shirt', 'synthetic-beta-shirt']);
    assert.equal((await dbProducts.getProductBySlug(catalog.slug))._id, productId);
    const adminList = await call(adminProducts, 'GET', { token: admin }); assert.deepEqual(adminList.data.map(x => x.slug), ['synthetic-alpha-shirt', 'synthetic-beta-shirt']);
  });
  await check('admin roles and user save preserve fields/permissions', async () => {
    const body = { userId: oauthId.toUpperCase(), role: 'SEO' };
    assert.equal((await call(adminUsers, 'PUT', { token: clientToken, body })).code, 401);
    assert.equal((await call(adminUsers, 'PUT', { token: admin, body: { ...body, role: 'invalid' } })).code, 400);
    assert.equal((await call(adminUsers, 'PUT', { token: admin, body: { ...body, userId: '123456789012' } })).code, 400);
    assert.equal((await call(adminUsers, 'PUT', { token: admin, body })).code, 200);
    const list = await call(adminUsers, 'GET', { token: admin }); assert.equal(list.code, 200); assert.equal(list.data.length, 2);
    assert.equal(list.data.find(x => x._id === oauthId).role, 'SEO'); assert.ok(list.data.every(x => x.password === undefined));
    for (const role of ['super-user', 'SEO']) assert.equal((await call(adminUsers, 'GET', { token: await sign(oauthId, role) })).code, 200);
  });
  await check('order creation checks catalog price, owner, IDs and populate', async () => {
    const order = { orderItems: [{ _id: productId, title: catalog.title, size: 'M', quantity: 1, slug: catalog.slug, image: images[0], price: 100 }],
      shippingAddress: { firstName: 'Synthetic', lastName: 'Only', address: 'Synthetic address', zip: '0', city: 'Fixture', country: 'AR', phone: '0' },
      numberOfItems: 1, subTotal: 100, tax: 21, total: 121, isPaid: true };
    assert.equal((await call(orders, 'POST', { body: order })).code, 401);
    assert.equal((await call(orders, 'POST', { token: clientToken, body: { ...order, total: 120 } })).code, 400);
    const created = await call(orders, 'POST', { token: clientToken, body: order }); assert.equal(created.code, 201);
    orderId = created.data._id; assert.match(orderId, /^[0-9a-f]{24}$/); assert.equal(created.data.user, userId); assert.equal(created.data.isPaid, false);
    assert.equal((await dbOrders.getOrderById(orderId))._id, orderId);
    assert.equal(await dbOrders.getOrderById('123456789012'), null);
    assert.equal((await dbOrders.getOrdersByUser(userId)).length, 1); assert.deepEqual(await dbOrders.getOrdersByUser(oauthId), []);
    const listed = await call(adminOrders, 'GET', { token: admin }); assert.equal(listed.code, 200); assert.equal(listed.data.length, 1);
    assert.deepEqual(listed.data[0].user, { _id: userId, name: 'Synthetic user', email });
  });
  await check('payment authorization, atomic owner update and idempotence with mock provider', async () => {
    const body = { orderId, transactionId: TX };
    assert.equal((await call(pay, 'POST', { body })).code, 401);
    assert.equal((await call(pay, 'POST', { token: oauthToken, body })).code, 404);
    assert.deepEqual(paymentCalls, []);
    assert.equal((await call(pay, 'POST', { token: clientToken, body })).code, 200);
    assert.deepEqual(paymentCalls, ['post', 'get']);
    const paid = await dbOrders.getOrderById(orderId); assert.equal(paid.isPaid, true); assert.equal(paid.transactionId, TX);
    assert.equal((await call(pay, 'POST', { token: clientToken, body })).code, 200);
    assert.equal((await call(pay, 'POST', { token: clientToken, body: { ...body, transactionId: 'DIFFERENT' } })).code, 409);
    assert.deepEqual(paymentCalls, ['post', 'get']);
  });
  await check('dashboard six countDocuments queries preserve counts and deny clients', async () => {
    assert.equal((await call(dashboard, 'GET', { token: clientToken })).code, 401);
    const result = await call(dashboard, 'GET', { token: admin }); assert.equal(result.code, 200);
    assert.deepEqual(result.data, { numberOfOrders: 1, paidOrders: 1, numberOfClients: 1, numberOfProducts: 2, productsWithNoInventory: 1, lowInventory: 2, notPaidOrders: 0 });
  });
  await check('strictQuery explicitly preserved, unique indexes, deletion scoped to synthetic DB', async () => {
    await db.connect();
    for (const model of [User, Product, Order]) assert.equal(model.schema.options.strictQuery, true);
    const indexes = await Product.collection.indexes();
    assert.ok(indexes.some(index => index.unique && index.key.slug === 1));
    assert.ok(indexes.some(index => index.weights?.title === 1 && index.weights?.tags === 1));
    const deleted = await Product.deleteOne({ slug: 'synthetic-beta-shirt' }); assert.equal(deleted.deletedCount, 1);
    assert.equal(await Product.countDocuments({}), 1); await db.disconnect();
  });
}
const originalLog = console.log;
console.log = (...args) => { assert.ok(!args.some(arg => typeof arg === 'string' && arg.includes('mongodb://')), 'Database URI must not be logged'); originalLog(...args); };
run().then(() => console.log('Real Mongo integration: ' + passed + ' passed')).catch(error => {
  console.error(error.message); process.exitCode = 1;
}).finally(async () => {
  try {
    await mongoose.disconnect(); await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
    assert.equal(mongoose.connection.name, dbName); await mongoose.connection.dropDatabase(); await mongoose.disconnect();
  } finally {
    Module._load = originalLoad; require.extensions['.ts'] = originalTs; console.log = originalLog;
  }
});