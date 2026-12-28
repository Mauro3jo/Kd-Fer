'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
// Next 12 bootstraps these fetch globals in Node and the Edge middleware runtime.
require('next/dist/server/node-polyfill-fetch');
const root = path.resolve(__dirname, '..');

// Test-only process settings. Never load dotenv or an application database.
const syntheticEnv = {
  NEXTAUTH_URL: 'http://127.0.0.1:9',
  NEXTAUTH_SECRET: 'not-a-production-auth-secret-for-unit-test',
  GITHUB_ID: 'fixture-github-id', GITHUB_SECRET: 'fixture-github-password',
  GOOGLE_CLIENT_ID: 'fixture-google-id', GOOGLE_CLIENT_SECRET: 'fixture-google-password',
  FACEBOOK_CLIENT_ID: 'fixture-facebook-id', FACEBOOK_CLIENT_SECRET: 'fixture-facebook-password',
};
process.env.NEXTAUTH_URL = syntheticEnv.NEXTAUTH_URL;
process.env.NEXTAUTH_SECRET = syntheticEnv.NEXTAUTH_SECRET;
const { encode, decode, getToken } = require('next-auth/jwt');
const secret = syntheticEnv.NEXTAUTH_SECRET;
const cookieName = 'next-auth.session-token';
let logCount = 0;
const silentConsole = { log: () => { logCount++; }, warn: () => {}, error: () => {} };

const user = { id: 'fixture-user', name: 'Synthetic user', email: 'fixture@example.invalid', role: 'client' };
const admin = { ...user, id: 'fixture-admin', role: 'admin' };
const oauthUser = { ...user, id: 'fixture-oauth-user' };
let credentialCalls = 0;
const dbUsers = {
  async checkUserEmailPassword(email, password) {
    credentialCalls++;
    return email === user.email && password === 'fixture-only-login-password' ? user : null;
  },
  async oAUthToDbUser(email, name) {
    assert.equal(email, oauthUser.email);
    assert.equal(name, oauthUser.name);
    return oauthUser;
  },
};
class ResponseFixture {
  constructor(body, init) { this.status = init.status; this.body = JSON.parse(body); }
}
const NextResponse = {
  redirect: location => ({ kind: 'redirect', location }),
  next: () => ({ kind: 'next' }),
};
function loadSource(file) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const module = { exports: {} };
  const allowedProviders = new Set([
    'next-auth/providers/github', 'next-auth/providers/google',
    'next-auth/providers/facebook', 'next-auth/providers/credentials',
  ]);
  function requireFixture(id) {
    if (id === '../../../database') return { dbUsers };
    if (id === 'next-auth') return config => config;
    if (id === 'next-auth/jwt') return { getToken };
    if (id === 'next/server') return { NextResponse };
    if (allowedProviders.has(id)) return require(id);
    throw new Error('Unexpected dependency in isolated auth test: ' + id);
  }
  const execute = vm.runInThisContext('(function(require,module,exports,process,console,Response){\n' + outputText + '\n})', { filename: file });
  execute(requireFixture, module, module.exports, { env: syntheticEnv }, silentConsole, ResponseFixture);
  return module.exports;
}
const request = (page, token, authorization) => ({
  page: { name: page },
  cookies: token ? { [cookieName]: token } : {},
  headers: {
    authorization,
    get(name) { return name.toLowerCase() === 'authorization' ? authorization : undefined; },
  },
});

async function run() {
  const config = loadSource('pages/api/auth/[...nextauth].ts').default;
  assert.deepEqual(config.providers.map(provider => provider.id), ['credentials', 'github', 'google', 'facebook']);
  const credentials = config.providers[0].options;
  assert.equal(config.session.strategy, 'jwt');
  assert.equal(config.session.maxAge, 2592000);
  assert.equal(config.pages.signIn, '/auth/login');
  assert.equal(config.pages.newUser, '/auth/register');
  assert.equal(config.providers[1].options.clientId, syntheticEnv.GITHUB_ID);
  assert.equal(config.providers[2].options.clientId, syntheticEnv.GOOGLE_CLIENT_ID);
  assert.equal(config.providers[3].options.clientId, syntheticEnv.FACEBOOK_CLIENT_ID);
  assert.equal(await credentials.authorize({ email: user.email, password: 'fixture-only-login-password' }), user);
  assert.equal(await credentials.authorize({ email: user.email, password: 'wrong-fixture-password' }), null);
  assert.equal(await credentials.authorize({ email: 'absent@example.invalid', password: 'fixture-only-login-password' }), null);
  assert.equal(credentialCalls, 3);
  const credentialToken = await config.callbacks.jwt({ token: {}, account: { type: 'credentials' }, user });
  assert.equal(credentialToken.user, user);
  const returnedSession = await config.callbacks.session({ session: {}, token: credentialToken });
  assert.equal(returnedSession.user, user);
  assert.equal(returnedSession.user.role, 'client');
  const oauthToken = await config.callbacks.jwt({
    token: {}, account: { type: 'oauth', access_token: 'fixture-oauth-access' }, user: oauthUser,
  });
  assert.equal(oauthToken.user, oauthUser);
  const oauthSession = await config.callbacks.session({ session: {}, token: oauthToken });
  assert.equal(oauthSession.accessToken, 'fixture-oauth-access');
  assert.equal(oauthSession.user, oauthUser);
  assert.equal((await config.callbacks.jwt({ token: credentialToken })).user, user);

  const memberToken = await encode({ token: { user }, secret, maxAge: 3600 });
  const adminToken = await encode({ token: { user: admin }, secret, maxAge: 3600 });
  const expired = await encode({ token: { user: admin }, secret, maxAge: -60 });
  assert.equal((await decode({ token: memberToken, secret })).user.role, 'client');
  assert.equal((await getToken({ req: request('/checkout', memberToken), secret })).user.id, user.id);
  assert.equal((await getToken({ req: request('/checkout', null, 'Bearer ' + memberToken), secret })).user.id, user.id);
  const edgeRequest = { ...request('/checkout'), cookies: new Map(), headers: new Headers({ authorization: 'Bearer ' + memberToken }) };
  assert.equal((await getToken({ req: edgeRequest, secret })).user.id, user.id);
  assert.equal(await getToken({ req: request('/checkout', 'not-a-session'), secret }), null);
  assert.equal(await getToken({ req: request('/checkout', expired), secret }), null);
  assert.equal(await getToken({ req: request('/checkout'), secret }), null);

  const adminMiddleware = loadSource('pages/admin/_middleware.ts').middleware;
  const apiMiddleware = loadSource('pages/api/admin/_middleware.ts').middleware;
  const checkoutMiddleware = loadSource('pages/checkout/_middleware.ts').middleware;
  const hooksMiddleware = loadSource('hooks/_middleware.ts').middleware;
  assert.deepEqual(await adminMiddleware(request('/admin')), { kind: 'redirect', location: '/auth/login?p=/admin' });
  assert.deepEqual(await adminMiddleware(request('/admin', memberToken)), { kind: 'redirect', location: '/' });
  assert.equal((await adminMiddleware(request('/admin', adminToken))).kind, 'next');
  assert.equal((await apiMiddleware(request('/api/admin/products'))).status, 401);
  assert.equal((await apiMiddleware(request('/api/admin/products', memberToken))).status, 401);
  assert.equal((await apiMiddleware(request('/api/admin/products', 'not-a-session'))).status, 401);
  assert.equal((await apiMiddleware(request('/api/admin/products', adminToken))).kind, 'next');
  assert.equal((await apiMiddleware(request('/api/admin/products', null, 'Bearer not-a-session'))).status, 401);
  for (const role of ['super-user', 'SEO']) {
    const token = await encode({ token: { user: { ...user, role } }, secret });
    assert.equal((await apiMiddleware(request('/api/admin/products', token))).kind, 'next');
    assert.equal((await hooksMiddleware(request('/private', token))).kind, 'next');
    assert.deepEqual(await adminMiddleware(request('/admin', token)), { kind: 'redirect', location: '/' });
  }
  assert.deepEqual(await checkoutMiddleware(request('/checkout/address')), { kind: 'redirect', location: '/auth/login?p=/checkout/address' });
  assert.equal((await checkoutMiddleware(request('/checkout/address', memberToken))).kind, 'next');
  assert.deepEqual(await checkoutMiddleware(request('/checkout/address', expired)), { kind: 'redirect', location: '/auth/login?p=/checkout/address' });

  // The local verification generates this fixture with the previous exact dependency.
  const legacyFixture = path.join(root, '.next', 'auth-legacy-jwt-fixture.txt');
  if (fs.existsSync(legacyFixture)) {
    const token = fs.readFileSync(legacyFixture, 'utf8').trim();
    assert.equal((await decode({ token, secret })).user.role, 'admin');
    assert.equal((await adminMiddleware(request('/admin', token))).kind, 'next');
    console.log('PASS previous-version synthetic session compatibility');
  }
  assert.equal(logCount, 0, 'Credentials must not be logged');
  console.log('PASS Credentials, isolated providers, JWT/session, roles, expiry and middleware');
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
