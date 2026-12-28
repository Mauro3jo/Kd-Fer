'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { Types } = require('mongoose');
require('next/dist/server/node-polyfill-fetch');
const { encode } = require('next-auth/jwt');
const authSecret = 'synthetic-api-input-test-secret';
process.env.NEXTAUTH_SECRET = authSecret;
process.env.NEXTAUTH_URL = 'http://127.0.0.1:9';
let adminToken;

const originalLoad = Module._load;
const originalTs = Module._extensions['.ts'];
const root = path.resolve(__dirname, '..');
const events = [];
process.env.CLOUDINARY_URL = '';
process.env.HOST_NAME = 'https://example.invalid/';
let shouldFailUpdate = false;
let userResult;
let productResult;
let listResult;
const id = '507f1f77bcf86cd799439011';
const user = { _id: id, name: 'Fixture', email: 'fixture@example.invalid', password: 'fixture-hash', role: 'client',
    async save() { events.push(['user.save', this.role]); } };
const product = { _id: id, title: 'Fixture', slug: 'fixture', images: ['file1.jpg', 'file2.jpg'],
    async update(data, options) { events.push(['product.update', data, options]); },
    async updateOne(data, options) {
        events.push(['product.updateOne', data, options]);
        if (shouldFailUpdate) throw new Error('Synthetic write failure');
    } };

const query = value => ({
    select() { return this; },
    lean() { return Promise.resolve(value); },
    then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); }
});
class User {
    constructor(data) { Object.assign(this, data, { _id: id }); events.push(['user.new', data]); }
    async save() { events.push(['user.saveNew']); }
    static findOne(filter) { events.push(['user.findOne', filter]); return query(userResult); }
    static findById(value) { events.push(['user.findById', value]); return query(userResult); }
}
class Product {
    constructor(data) { Object.assign(this, data); events.push(['product.new', data]); }
    async save() { events.push(['product.save']); }
    static findOne(filter) { events.push(['product.findOne', filter]); return query(productResult); }
    static findById(value) { events.push(['product.findById', value]); return query(productResult); }
    static find(filter) { events.push(['product.find', filter]); return query(listResult); }
}

Module._extensions['.ts'] = (mod, filename) => {
    if (!filename.startsWith(root + path.sep)) throw new Error('Unexpected TS import outside test checkout');
    const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
        fileName: filename
    });
    mod._compile(result.outputText, filename);
};

const validations = require('../utils/validations.ts');
Module._load = function (request, parent, isMain) {
    if (parent && parent.filename.startsWith(root + path.sep)) {
        switch (request) {
        case '../../../database':
            return { db: { async connect() { events.push(['db.connect']); }, async disconnect() { events.push(['db.disconnect']); } },
                SHOP_CONSTANTS: { validGenders: ['men', 'women', 'kid', 'unisex'] } };
        case '../../../models': return { User, Product };
        case '../../../utils': return { validations, jwt: { signToken: () => 'synthetic-token' } };
        case 'bcryptjs': return { compareSync: input => input === 'correct-password', hashSync: () => 'fixture-hash' };
        case 'cloudinary':
            return { v2: { config() {}, uploader: { async destroy(id) { events.push(['cloudinary.destroy', id]); } } } };
        }
    }
    return originalLoad.call(this, request, parent, isMain);
};

const login = require('../pages/api/user/login.ts').default;
const register = require('../pages/api/user/register.ts').default;
const products = require('../pages/api/products/index.ts').default;
const slug = require('../pages/api/products/[slug].ts').default;
const adminUsers = require('../pages/api/admin/users.ts').default;
const adminProducts = require('../pages/api/admin/products.ts').default;

function reset() {
    events.length = 0;
    userResult = user;
    productResult = product;
    listResult = [];
    shouldFailUpdate = false;
    user.role = 'client';
    product.images = ['file1.jpg', 'file2.jpg'];
}
async function call(handler, method, body, query) {
    const response = { code: 200, data: undefined,
        status(code) { this.code = code; return this; },
        json(data) { this.data = data; return this; }
    };
    const protectedRoute = handler === adminUsers || handler === adminProducts;
    const cookies = protectedRoute ? { 'next-auth.session-token': adminToken } : {};
    await handler({ method, body, query: query || {}, cookies, headers: {} }, response);
    return response;
}
const event = name => events.find(item => item[0] === name);
function noDB() { assert.equal(event('db.connect'), undefined, 'invalid data reached DB'); }
function literalId(filter) {
    assert.ok(filter._id.$eq instanceof Types.ObjectId);
    assert.equal(filter._id.$eq.toHexString(), id);
}
const cases = [];
function test(name, fn) { cases.push([name, fn]); }
const badScalar = [{ $ne: null }, ['fixture@example.invalid'], null, 42];
for (const value of badScalar) {
    test('login rejects non-string email before DB: ' + JSON.stringify(value), async () => {
        assert.equal((await call(login, 'POST', { email: value, password: 'correct-password' })).code, 400);
        noDB();
    });
}
test('login rejects non-string password before DB', async () => {
    assert.equal((await call(login, 'POST', { email: user.email, password: [] })).code, 400); noDB();
});
test('login accepts scalar email and preserves success payload', async () => {
    const result = await call(login, 'POST', { email: user.email, password: 'correct-password' });
    assert.equal(result.code, 200); assert.equal(result.data.token, 'synthetic-token');
    assert.deepEqual(result.data.user, { email: user.email, role: 'client', name: user.name });
    assert.deepEqual(event('user.findOne')[1], { email: { $eq: user.email } });
});
test('login rejects wrong password or absent user', async () => {
    assert.equal((await call(login, 'POST', { email: user.email, password: 'wrong-password' })).code, 400);
    userResult = null;
    assert.equal((await call(login, 'POST', { email: user.email, password: 'correct-password' })).code, 400);
});
test('register rejects array email even if String(value) resembles valid email', async () => {
    const result = await call(register, 'POST', { email: [user.email], password: 'correct-password', name: 'Fixture' });
    assert.equal(result.code, 400); noDB();
});
test('register rejects array password and name before DB', async () => {
    assert.equal((await call(register, 'POST', { email: user.email, password: ['1','2','3','4','5','6'], name: 'Fixture' })).code, 400); noDB();
    assert.equal((await call(register, 'POST', { email: user.email, password: 'correct-password', name: ['a','b'] })).code, 400); noDB();
});
test('register accepts legitimate values and preserves duplicate rejection', async () => {
    const data = { email: user.email, password: 'correct-password', name: 'Fixture' };
    assert.equal((await call(register, 'POST', data)).code, 400);
    assert.deepEqual(event('user.findOne')[1], { email: { $eq: user.email } });
    userResult = null;
    const result = await call(register, 'POST', data);
    assert.equal(result.code, 200); assert.equal(result.data.user.role, 'client');
    assert.deepEqual(event('user.new')[1], { email: user.email, password: 'fixture-hash', name: 'Fixture', role: 'client' });
});
test('legacy login/register reject null request body', async () => {
    assert.equal((await call(login, 'POST', null)).code, 400);
    assert.equal((await call(register, 'POST', null)).code, 400); noDB();
});
test('public slug rejects arrays, objects and empty values before DB', async () => {
    for (const value of [['fixture'], { $ne: null }, '', undefined])
        assert.equal((await call(slug, 'GET', undefined, { slug: value })).code, 400);
    noDB();
});
test('public slug queries literal scalar and preserves 404', async () => {
    const result = await call(slug, 'GET', undefined, { slug: 'fixture' });
    assert.equal(result.code, 200);
    assert.deepEqual(event('product.findOne')[1], { slug: { $eq: 'fixture' } });
    productResult = null;
    assert.equal((await call(slug, 'GET', undefined, { slug: 'missing' })).code, 404);
});
test('public list preserves all and unknown gender fallback', async () => {
    for (const value of ['all', 'unknown', undefined]) {
        events.length = 0;
        assert.equal((await call(products, 'GET', undefined, { gender: value })).code, 200);
        assert.deepEqual(event('product.find')[1], {});
    }
});
test('public list validates gender type and literal allowed filter', async () => {
    assert.equal((await call(products, 'GET', undefined, { gender: ['men'] })).code, 400); noDB();
    assert.equal((await call(products, 'GET', undefined, { gender: 'men' })).code, 200);
    assert.deepEqual(event('product.find')[1], { gender: { $eq: 'men' } });
});
test('admin user rejects non-hex and operator-shaped IDs before DB', async () => {
    for (const value of [123, { $ne: null }, [id], 'abcd', 'abcdefghijkl'])
        assert.equal((await call(adminUsers, 'PUT', { userId: value, role: 'admin' })).code, 400);
    noDB();
});
test('admin user preserves valid role updates and rejects unknown roles', async () => {
    assert.equal((await call(adminUsers, 'PUT', { userId: id, role: 'unknown' })).code, 400); noDB();
    const result = await call(adminUsers, 'PUT', { userId: id, role: 'SEO' });
    assert.equal(result.code, 200); assert.equal(user.role, 'SEO');
    literalId(event('user.findOne')[1]);
    userResult = null;
    assert.equal((await call(adminUsers, 'PUT', { userId: id, role: 'admin' })).code, 404);
});
const validProduct = { title: 'Synthetic fixture', description: 'Synthetic test', slug: 'synthetic-fixture',
    images: ['fixture1.jpg', 'fixture2.jpg'], price: 100, inStock: 3, sizes: ['M'], tags: ['synthetic'], type: 'shirts', gender: 'unisex' };
test('admin create rejects non-scalar slug, null body and malformed images', async () => {
    for (const data of [{ ...validProduct, slug: { $ne: null } }, { ...validProduct, images: 'not-an-array' }, null])
        assert.equal((await call(adminProducts, 'POST', data)).code, 400);
    noDB();
});
test('admin create queries scalar literal; allows one image and preserves duplicate and creation responses', async () => {
    const data = { ...validProduct, images: ['fixture.jpg'], __v: 5, updatedAt: 'discarded' };
    assert.equal((await call(adminProducts, 'POST', data)).code, 400);
    assert.deepEqual(event('product.findOne')[1], { slug: { $eq: data.slug } });
    productResult = null;
    assert.equal((await call(adminProducts, 'POST', data)).code, 201);
    const created = event('product.new')[1];
    assert.deepEqual(created, { ...validProduct, images: ['fixture.jpg'] });
});
test('admin update rejects operator fields, dotted keys and invalid images/IDs before DB or deletion', async () => {
    const base = { _id: id, ...validProduct };
    const invalid = [
        { ...base, $set: { title: 'unsupported' } }, { ...base, 'title.value': 'unsupported' },
        { ...base, images: ['only-one'] }, { ...base, images: ['one', { invalid: true }] },
        { ...base, _id: 123 }, { ...base, price: { invalid: true } }, { ...base, gender: 'invalid' }
    ];
    for (const data of invalid) assert.equal((await call(adminProducts, 'PUT', data)).code, 400);
    noDB(); assert.equal(event('cloudinary.destroy'), undefined);
});
test('admin update uses literal ID and only approved values in $set, retains metadata compatibility', async () => {
    const data = { _id: id, ...validProduct, images: ['file1.jpg', 'file2.jpg'],
        createdAt: 'legacy', updatedAt: 'legacy', __v: 0 };
    const result = await call(adminProducts, 'PUT', data);
    assert.equal(result.code, 200);
    literalId(event('product.findOne')[1]);
    assert.deepEqual(event('product.updateOne').slice(1), [{ $set: { ...validProduct, images: data.images } }, { runValidators: true }]);
    assert.equal(result.data, product);
    assert.equal(event('cloudinary.destroy'), undefined);
});
test('admin update preserves partial product changes and existing missing-ID response', async () => {
    const data = { _id: id, images: ['file1.jpg', 'file2.jpg'], title: 'New title' };
    assert.equal((await call(adminProducts, 'PUT', data)).code, 200);
    assert.deepEqual(event('product.updateOne')[1], { $set: { images: data.images, title: data.title } });
    productResult = null;
    assert.equal((await call(adminProducts, 'PUT', data)).code, 400);
});

test('admin update removes images only after successful database write', async () => {
    product.images = ['file1.jpg', 'file2.jpg', 'removed.jpg'];
    const result = await call(adminProducts, 'PUT', { _id: id, images: ['file1.jpg', 'file2.jpg'] });
    assert.equal(result.code, 200);
    assert.deepEqual(event('cloudinary.destroy'), ['cloudinary.destroy', 'removed']);
    assert.ok(events.indexOf(event('product.updateOne')) < events.indexOf(event('cloudinary.destroy')));
});
test('admin update does not delete cloud images if database write fails', async () => {
    product.images = ['file1.jpg', 'file2.jpg', 'removed.jpg'];
    shouldFailUpdate = true;
    const result = await call(adminProducts, 'PUT', { _id: id, images: ['file1.jpg', 'file2.jpg'] });
    assert.equal(result.code, 400);
    assert.equal(event('cloudinary.destroy'), undefined);
});

(async () => {
    let failures = 0;
    try {
        adminToken = await encode({ token: { user: { _id: id, role: 'admin' } }, secret: authSecret, maxAge: 3600 });
        for (const [name, fn] of cases) {
            reset();
            try { await fn(); console.log('PASS ' + name); }
            catch (error) { failures++; console.error('FAIL ' + name + ': ' + error.message); }
        }
        console.log(cases.length - failures + '/' + cases.length + ' regression tests passed');
        if (failures) process.exitCode = 1;
    } finally {
        Module._load = originalLoad;
        if (originalTs) Module._extensions['.ts'] = originalTs;
        else delete Module._extensions['.ts'];
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
