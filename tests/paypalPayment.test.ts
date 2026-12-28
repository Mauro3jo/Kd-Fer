import assert from 'assert';
import { completePayment, fetchPayPalOrder, isPayPalOrderId, trustedPayPalOrigin } from '../utils/paypalPayment';

const ORDER = '0123456789abcdef01234567';
const USER = '0123456789abcdef01234568';
const TX = 'TESTORDER123';
const ORIGIN = 'https://api-m.sandbox.paypal.com';
const config = {
    oauthUrl: ORIGIN + '/v1/oauth2/token',
    ordersUrl: ORIGIN + '/v2/checkout/orders',
    clientId: 'synthetic-client',
    secret: 'synthetic-secret',
};
const completed = { id: TX, status: 'COMPLETED', purchase_units: [{ amount: { value: '42.00' } }] };

async function run() {
    for (const invalid of [null, {}, [], '', 'A B', 'A/B', 'lowercase', 'A'.repeat(37)]) {
        assert.equal(isPayPalOrderId(invalid), false);
    }
    assert.equal(isPayPalOrderId('A'), true);
    assert.equal(isPayPalOrderId(TX), true);
    assert.equal(isPayPalOrderId('Z'.repeat(36)), true);
    assert.equal(trustedPayPalOrigin(config), ORIGIN);
    const live = 'https://api-m.paypal.com';
    assert.equal(trustedPayPalOrigin({
        oauthUrl: live + '/v1/oauth2/token', ordersUrl: live + '/v2/checkout/orders',
    }), live);

    const legacySandbox = 'https://api.sandbox.paypal.com';
    const legacyLive = 'https://api.paypal.com';
    const legacyConfigs = [
        { ...config, oauthUrl: legacySandbox + '/v1/oauth2/token', ordersUrl: legacySandbox + '/v2/checkout/orders' },
        { ...config, oauthUrl: legacySandbox + '/v1/oauth2/token', ordersUrl: ORIGIN + '/v2/checkout/orders/' },
        { ...config, oauthUrl: ORIGIN + '/v1/oauth2/token', ordersUrl: legacySandbox + '/v2/checkout/orders/' },
        { ...config, ordersUrl: ORIGIN + '/v2/checkout/orders/' },
    ];
    for (const legacy of legacyConfigs) assert.equal(trustedPayPalOrigin(legacy), ORIGIN);
    const liveLegacyConfigs = [
        { ...config, oauthUrl: legacyLive + '/v1/oauth2/token', ordersUrl: legacyLive + '/v2/checkout/orders' },
        { ...config, oauthUrl: live + '/v1/oauth2/token', ordersUrl: legacyLive + '/v2/checkout/orders/' },
    ];
    for (const legacy of liveLegacyConfigs) assert.equal(trustedPayPalOrigin(legacy), live);

    const calls: Array<{ method: string; url: string; maxRedirects: number; timeout: number }> = [];
    const http = {
        async post(url: string, body: URLSearchParams, options: { maxRedirects: number; timeout: number; headers: Record<string, string> }) {
            calls.push({ method: 'POST', url, maxRedirects: options.maxRedirects, timeout: options.timeout });
            assert.equal(body.get('grant_type'), 'client_credentials');
            assert.ok(options.headers.Authorization.startsWith('Basic '));
            return { data: { access_token: 'synthetic-token' } };
        },
        async get(url: string, options: { maxRedirects: number; timeout: number; headers: Record<string, string> }) {
            calls.push({ method: 'GET', url, maxRedirects: options.maxRedirects, timeout: options.timeout });
            assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
            return { data: completed };
        },
    };

    for (const invalidConfig of [
        { ...config, ordersUrl: 'https://example.invalid/v2/checkout/orders' },
        { ...config, oauthUrl: 'http://api-m.sandbox.paypal.com/v1/oauth2/token' },
        { ...config, ordersUrl: live + '/v2/checkout/orders' },
        { ...config, ordersUrl: ORIGIN + '/unexpected' },
        { ...config, ordersUrl: ORIGIN + '/v2/checkout/orders?test=1' },
        { ...config, ordersUrl: legacyLive + '/v2/checkout/orders' },
        { ...config, oauthUrl: legacyLive + '/v1/oauth2/token', ordersUrl: legacySandbox + '/v2/checkout/orders' },
        { ...config, oauthUrl: legacySandbox + '/v1/oauth2/token?test=1' },
        { ...config, ordersUrl: legacySandbox + '/v2/checkout/orders#fragment' },
        { ...config, ordersUrl: 'http://api.sandbox.paypal.com/v2/checkout/orders' },
        { ...config, ordersUrl: 'https://api.sandbox.paypal.com:8443/v2/checkout/orders' },
        { ...config, ordersUrl: 'https://api.sandbox.paypal.com.example.invalid/v2/checkout/orders' },
        { ...config, ordersUrl: 'https://user@api.sandbox.paypal.com/v2/checkout/orders' },
        { ...config, ordersUrl: legacySandbox + '/v2/checkout/orders//' },
        { ...config, clientId: '' },
    ]) {
        await assert.rejects(fetchPayPalOrder(http, invalidConfig, TX));
    }
    await assert.rejects(fetchPayPalOrder(http, config, { id: TX }));
    assert.equal(calls.length, 0);
    assert.deepEqual(await fetchPayPalOrder(http, config, TX), completed);
    assert.deepEqual(calls, [
        { method: 'POST', url: ORIGIN + '/v1/oauth2/token', maxRedirects: 0, timeout: 10000 },
        { method: 'GET', url: ORIGIN + '/v2/checkout/orders/' + TX, maxRedirects: 0, timeout: 10000 },
    ]);

    for (const [expectedOrigin, configs] of [[ORIGIN, legacyConfigs], [live, liveLegacyConfigs]] as const) {
        for (const legacy of configs) {
            calls.length = 0;
            assert.deepEqual(await fetchPayPalOrder(http, legacy, TX), completed);
            assert.deepEqual(calls, [
                { method: 'POST', url: expectedOrigin + '/v1/oauth2/token', maxRedirects: 0, timeout: 10000 },
                { method: 'GET', url: expectedOrigin + '/v2/checkout/orders/' + TX, maxRedirects: 0, timeout: 10000 },
            ]);
        }
    }

    const invalidOAuthHttp = {
        ...http,
        async post() { return { data: { access_token: null } }; },
    };
    const initialCalls = calls.length;
    await assert.rejects(fetchPayPalOrder(invalidOAuthHttp, config, TX));
    assert.equal(calls.length, initialCalls);

    const make = (options: {
        user?: string | null;
        order?: { total: number; isPaid: boolean; transactionId?: string } | null;
        payment?: unknown;
        fail?: boolean;
        update?: boolean;
    } = {}) => {
        const events: string[] = [];
        return {
            events,
            deps: {
                async getUserId() { events.push('session'); return options.user === undefined ? USER : options.user; },
                async getOrder(id: string, owner: string) {
                    events.push('lookup'); assert.equal(id, ORDER); assert.equal(owner, USER);
                    return options.order === undefined ? { total: 42, isPaid: false } : options.order;
                },
                async fetchOrder(id: string) {
                    events.push('http'); assert.equal(id, TX);
                    if (options.fail) throw new Error('synthetic upstream failure');
                    return options.payment === undefined ? completed : options.payment;
                },
                async markPaid(id: string, owner: string, tx: string) {
                    events.push('write'); assert.equal(id, ORDER); assert.equal(owner, USER); assert.equal(tx, TX);
                    return options.update !== false;
                },
            },
        };
    };
    const validBody = { orderId: ORDER, transactionId: TX };
    const invalidBodies = [null, [], {}, { ...validBody, transactionId: [] }, { ...validBody, orderId: 1 }];
    for (const body of invalidBodies) {
        const x = make();
        assert.equal((await completePayment(body, x.deps)).status, 400);
        assert.deepEqual(x.events, []);
    }
    let x = make({ user: null });
    assert.equal((await completePayment(validBody, x.deps)).status, 401);
    assert.deepEqual(x.events, ['session']);
    x = make({ order: null });
    assert.equal((await completePayment(validBody, x.deps)).status, 404);
    assert.deepEqual(x.events, ['session', 'lookup']);
    x = make({ order: { total: 42, isPaid: true, transactionId: TX } });
    assert.equal((await completePayment(validBody, x.deps)).status, 200);
    assert.deepEqual(x.events, ['session', 'lookup']);
    x = make({ order: { total: 42, isPaid: true, transactionId: 'OTHER' } });
    assert.equal((await completePayment(validBody, x.deps)).status, 409);
    assert.deepEqual(x.events, ['session', 'lookup']);
    for (const payment of [
        null,
        { ...completed, id: 'OTHER' },
        { ...completed, status: 'CREATED' },
        { ...completed, purchase_units: [] },
        { ...completed, purchase_units: [{ amount: { value: '41.00' } }] },
        { ...completed, purchase_units: [{ amount: { value: '42abc' } }] },
    ]) {
        x = make({ payment });
        assert.notEqual((await completePayment(validBody, x.deps)).status, 200);
        assert.deepEqual(x.events, ['session', 'lookup', 'http']);
    }
    x = make({ fail: true });
    const failed = await completePayment(validBody, x.deps);
    assert.equal(failed.status, 502);
    assert.ok(!failed.message.includes('synthetic upstream failure'));
    assert.deepEqual(x.events, ['session', 'lookup', 'http']);
    x = make({ update: false });
    assert.equal((await completePayment(validBody, x.deps)).status, 409);
    assert.deepEqual(x.events, ['session', 'lookup', 'http', 'write']);
    x = make();
    assert.equal((await completePayment(validBody, x.deps)).status, 200);
    assert.deepEqual(x.events, ['session', 'lookup', 'http', 'write']);
    console.log('PASS: PayPal destination/identifier, mocked HTTP/session/DB, authorization, idempotency and error handling');
}
run().catch(error => { console.error(error); process.exitCode = 1; });