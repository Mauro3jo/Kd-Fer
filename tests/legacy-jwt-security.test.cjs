'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const jsonwebtoken = require('jsonwebtoken');
const { Types } = require('mongoose');
const root = path.resolve(__dirname, '..');

// Synthetic UTF-8 fixture only. The application's actual environment is never loaded.
const seed = 'fixture-café-only-not-a-production-key';
const wrongSeed = 'another-synthetic-key';
const email = 'Fixture@Example.Invalid';
const password = 'fixture-password-only';
const id = '507f1f77bcf86cd799439011';
const objectId = new Types.ObjectId(id);
const ttl = 30 * 24 * 60 * 60;
const now = Math.floor(Date.now() / 1000);
const claims = { _id: id, email, iat: now, exp: now + ttl };
const payload64 = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

// Independent HS256/JWS fixture: verifies old and new packages against the same wire format.
function fixtureToken(payload, algorithm = 'HS256', key = seed) {
  const data = payload64({ alg: algorithm, typ: 'JWT' }) + '.' + payload64(payload);
  if (algorithm === 'none') return data + '.';
  const digest = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' }[algorithm];
  return data + '.' + crypto.createHmac(digest, Buffer.from(key, 'utf8')).update(data).digest('base64url');
}
const legacy = fixtureToken(claims);
const wrongSignature = fixtureToken(claims, 'HS256', wrongSeed);
const expired = fixtureToken({ ...claims, iat: now - ttl - 60, exp: now - 60 });
const future = fixtureToken({ ...claims, nbf: now + 3600 });
const unsigned = fixtureToken(claims, 'none');
const wrongAlgorithms = ['HS384', 'HS512'].map(algorithm => fixtureToken(claims, algorithm));

let logCalls = 0;
const silentConsole = { log() { logCalls++; }, warn() {}, error() {} };
function load(file, overrides = {}, env = { JWT_SECRET_SEED: seed }) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const fixtureModule = { exports: {} };
  function fixtureRequire(id) {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id];
    if (id === 'jsonwebtoken') return jsonwebtoken;
    if (id === 'node:crypto' || id === 'crypto') return crypto;
    throw new Error('Unexpected dependency in isolated JWT test: ' + id);
  }
  const execute = vm.runInThisContext('(function(require,module,exports,process,console){\n' + outputText + '\n})', { filename: file });
  execute(fixtureRequire, fixtureModule, fixtureModule.exports, { env }, silentConsole);
  return fixtureModule.exports;
}

const jwt = load('utils/jwt.ts');
const validations = load('utils/validations.ts');
const events = [];
const stored = { _id: objectId, email: 'fixture@example.invalid', role: 'client', name: 'Fixture', password: 'synthetic-hash' };
let found = stored;
class User {
  constructor(data) { Object.assign(this, data, { _id: objectId }); events.push(['user.new', data]); }
  async save() { events.push(['user.save']); }
  static async findOne(filter) { events.push(['user.findOne', filter]); return found; }
  static findById(value) { events.push(['user.findById', value]); return { async lean() { return found; } }; }
}
const routeFixtures = {
  '../../../database': { db: {
    async connect() { events.push(['db.connect']); },
    async disconnect() { events.push(['db.disconnect']); },
  } },
  '../../../models': { User },
  '../../../utils': { jwt, validations },
  '../../../utils/jwt': jwt,
  '../../../utils/validations': validations,
  bcryptjs: {
    compareSync(value, hash) { events.push(['bcrypt.compare']); return value === password && hash === 'synthetic-hash'; },
    hashSync() { events.push(['bcrypt.hash']); return 'synthetic-hash'; },
  },
};
const login = load('pages/api/user/login.ts', routeFixtures).default;
const register = load('pages/api/user/register.ts', routeFixtures).default;
const refresh = load('pages/api/user/validate-token.ts', routeFixtures).default;
async function call(handler, method, body, cookies = {}) {
  const response = { code: 200, data: undefined,
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; return this; },
  };
  await handler({ method, body, cookies }, response);
  return response;
}
function noDB() {
  assert.equal(events.some(event => event[0] === 'db.connect' || event[0] === 'user.findById'), false);
}
function inspect(token, expectedEmail) {
  const decoded = jsonwebtoken.decode(token, { complete: true });
  assert.equal(decoded.header.alg, 'HS256');
  assert.equal(decoded.header.typ, 'JWT');
  assert.equal(decoded.payload._id, id);
  assert.equal(decoded.payload.email, expectedEmail);
  assert.deepEqual(Object.keys(decoded.payload).sort(), ['_id', 'email', 'exp', 'iat']);
  assert.equal(decoded.payload.exp - decoded.payload.iat, ttl);
  assert.ok(Math.abs(decoded.payload.iat - Math.floor(Date.now() / 1000)) <= 5);
  assert.equal(jsonwebtoken.verify(token, seed, { algorithms: ['HS256'] })._id, id);
}
async function rejects(token) {
  await assert.rejects(async () => jwt.isValidToken(token), error => error === 'JWT no es válido');
}

const compatibility = [];
const hardening = [];
const keep = (name, operation) => compatibility.push([name, operation]);
const secure = (name, operation) => hardening.push([name, operation]);
keep('HS256 legacy wire format matches independent UTF-8 HMAC fixture', async () => {
  const token = jsonwebtoken.sign({ _id: id, email, iat: now }, seed, { expiresIn: '30d' });
  assert.equal(token, legacy);
  assert.equal(await jwt.isValidToken(legacy), id);
});
keep('actual signToken preserves Mongo ObjectId, email, header and 30-day duration', async () => {
  const token = jwt.signToken(objectId, email);
  inspect(token, email);
  assert.equal(await jwt.isValidToken(token), id);
});
keep('missing JWT seed retains existing configuration error', async () => {
  const absent = load('utils/jwt.ts', {}, {});
  const empty = load('utils/jwt.ts', {}, { JWT_SECRET_SEED: '' });
  for (const helper of [absent, empty]) {
    assert.throws(() => helper.signToken(objectId, email), /No hay semilla de JWT/);
    await assert.rejects(async () => helper.isValidToken(legacy), /No hay semilla de JWT/);
  }
});
keep('legacy login preserves success shape and produces a verifiable token', async () => {
  const result = await call(login, 'POST', { email, password });
  assert.equal(result.code, 200);
  assert.deepEqual(result.data.user, { email, role: stored.role, name: stored.name });
  assert.deepEqual(events.find(item => item[0] === 'user.findOne')[1], { email: { $eq: email } });
  inspect(result.data.token, email);
  assert.equal(await jwt.isValidToken(result.data.token), id);
});
keep('legacy registration preserves case behavior, client role and token shape', async () => {
  found = null;
  const result = await call(register, 'POST', { email, password, name: 'Fixture' });
  assert.equal(result.code, 200);
  assert.deepEqual(result.data.user, { email, role: 'client', name: 'Fixture' });
  const created = events.find(item => item[0] === 'user.new')[1];
  assert.equal(created.email, email.toLocaleLowerCase());
  assert.equal(created.role, 'client');
  inspect(result.data.token, email);
  assert.equal(await jwt.isValidToken(result.data.token), id);
});
keep('legacy refresh verifies an old HS256 token and reads authoritative user data', async () => {
  const result = await call(refresh, 'GET', undefined, { token: legacy });
  assert.equal(result.code, 200);
  assert.deepEqual(result.data.user, { email: stored.email, role: stored.role, name: stored.name });
  assert.deepEqual(events.find(item => item[0] === 'user.findById'), ['user.findById', id]);
  inspect(result.data.token, stored.email);
  assert.equal(await jwt.isValidToken(result.data.token), id);
});
keep('legacy upper-case ObjectId remains accepted and refresh uses authoritative ID', async () => {
  const uppercase = id.toUpperCase();
  const token = fixtureToken({ ...claims, _id: uppercase });
  assert.equal(await jwt.isValidToken(token), uppercase);
  const result = await call(refresh, 'GET', undefined, { token });
  assert.equal(result.code, 200);
  assert.deepEqual(events.find(item => item[0] === 'user.findById'), ['user.findById', uppercase]);
  inspect(result.data.token, stored.email);
});
keep('refresh retains existing missing-user and unexpected-method responses', async () => {
  found = null;
  assert.equal((await call(refresh, 'GET', undefined, { token: legacy })).code, 400);
  events.length = 0;
  assert.equal((await call(refresh, 'POST', undefined, { token: legacy })).code, 400);
  noDB();
});
for (const [name, token] of [
  ['wrong signature', wrongSignature], ['expired', expired], ['not-before in future', future],
  ['unsigned none', unsigned], ['malformed', 'not.a.jwt'], ['long malformed', 'invalid.long.jwt.message'],
]) {
  keep('rejects ' + name + ' before DB', async () => {
    await rejects(token);
    assert.equal((await call(refresh, 'GET', undefined, { token })).code, 401);
    noDB();
  });
}
keep('refresh rejects missing token before DB', async () => {
  assert.equal((await call(refresh, 'GET', undefined)).code, 401); noDB();
});

function expectHardened(name, token) {
  secure(name + ' in verifier', async () => { await rejects(token); });
  secure(name + ' in refresh before DB', async () => {
    assert.equal((await call(refresh, 'GET', undefined, { token })).code, 401);
    noDB();
  });
}
for (const [index, token] of wrongAlgorithms.entries()) {
  expectHardened('rejects non-issued HMAC algorithm ' + ['HS384', 'HS512'][index], token);
}
for (const [name, payload] of [
  ['missing ID', { email, iat: now, exp: now + ttl }],
  ['null ID', { ...claims, _id: null }],
  ['numeric ID', { ...claims, _id: 42 }],
  ['object ID', { ...claims, _id: { fixture: true } }],
  ['array ID', { ...claims, _id: [id] }],
  ['non-ObjectId text', { ...claims, _id: 'not-an-object-id' }],
  ['missing email', { _id: id, iat: now, exp: now + ttl }],
  ['non-string email', { ...claims, email: [email] }],
  ['scalar payload', 'fixture-only-payload'],
  ['missing expiry', { _id: id, email, iat: now }],
  ['missing issued-at', { _id: id, email, exp: now + ttl }],
  ['non-numeric issued-at', { ...claims, iat: 'fixture-string' }],
]) {
  expectHardened('rejects signed malformed payload: ' + name, fixtureToken(payload));
}
for (const [name, value] of [
  ['undefined', undefined], ['null', null], ['number', 42],
  ['object', {}], ['empty array', []], ['token array', [legacy]],
]) {
  expectHardened('rejects non-string runtime token: ' + name, value);
}

async function runGroup(name, cases) {
  let passed = 0, failed = 0;
  for (const [label, operation] of cases) {
    events.length = 0;
    found = stored;
    try { await operation(); passed++; console.log('PASS ' + label); }
    catch (error) { failed++; console.error('FAIL ' + label + ': ' + error.message); }
  }
  console.log(name + ': ' + passed + ' passed, ' + failed + ' failed');
  return failed;
}
(async () => {
  const baselineFailures = await runGroup('JWT compatibility', compatibility);
  const hardeningFailures = await runGroup('JWT hardening', hardening);
  assert.equal(logCalls, 0, 'Legacy authentication must not log fixture credential values');
  if (baselineFailures + hardeningFailures) process.exitCode = 1;
})().catch(error => { console.error(error.message); process.exitCode = 1; });
