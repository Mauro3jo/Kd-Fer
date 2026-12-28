'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

// This entry point is exclusively for sparse, isolated build QA checkouts.
assert.equal(process.env.KDFER_QA_BUILD, '1', 'Explicit synthetic build opt-in required');
const port = Number(process.env.KDFER_QA_MONGO_PORT);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Dedicated loopback MongoDB port required');
const root = path.resolve(__dirname, '..');
assert.ok(!fs.readdirSync(root).some(name => /^(\.env|env\.)/i.test(name)), 'Environment files must not be checked out');
const seedFile = path.join(root, 'database', 'seed-data.ts');
const imageDir = path.join(root, 'public', 'kd');
const images = ['KD-fer1.jpeg', 'KD-fer2.jpeg', 'KD-fer3.jpeg'].map(name => path.join(imageDir, name));
for (const file of [seedFile, ...images]) assert.equal(fs.existsSync(file), false, 'Real seed data and images must be excluded');
const guard = path.join(__dirname, 'qa-network-guard.cjs');
const uri = `mongodb://127.0.0.1:${port}/kdfer_buildqa_${crypto.randomBytes(8).toString('hex')}`;
process.env.KDFER_TEST_MONGO_PORT = String(port);
require(guard);
const mongoose = require('mongoose');
const created = [];
const syntheticJpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwAooooA/9k=', 'base64');

async function run() {
    try {
        fs.mkdirSync(imageDir, { recursive: true });
        for (const file of images) { fs.writeFileSync(file, syntheticJpeg, { flag: 'wx' }); created.push(file); }
        fs.writeFileSync(seedFile, 'export const initialData = { users: [], products: [] };\n', { flag: 'wx' });
        created.push(seedFile);
        await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
        await mongoose.connection.collection('products').insertOne({
            _id: new mongoose.Types.ObjectId('000000000000000000000001'),
            title: 'Synthetic build QA product', slug: 'kdfer-synthetic-product', description: 'Local fixture only',
            images: ['https://example.invalid/synthetic.png', 'https://example.invalid/synthetic2.png'], inStock: 3, price: 42, sizes: ['M'], tags: ['synthetic'],
            type: 'shirts', gender: 'unisex', createdAt: new Date('2025-01-01T00:00:00Z'), updatedAt: new Date('2025-01-01T00:00:00Z')
        });
        await mongoose.disconnect();
        const nodeDir = path.dirname(process.execPath);
        const systemPath = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin';
        const env = Object.fromEntries(Object.entries({
            SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: process.env.TEMP, TMP: process.env.TMP,
            TMPDIR: process.env.TMPDIR, PATH: nodeDir + path.delimiter + systemPath, USERPROFILE: root, HOME: root,
            CI: '1', NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NODE_OPTIONS: `--require "${guard.replace(/\\/g, '/')}"`,
            KDFER_TEST_MONGO_PORT: String(port), MONGO_URL: uri, HOST_NAME: 'http://127.0.0.1:9/',
            JWT_SECRET_SEED: 'synthetic-local-seed-not-production', NEXTAUTH_SECRET: 'synthetic-local-auth-not-production',
            NEXTAUTH_URL: 'http://127.0.0.1:9', GITHUB_ID: 'synthetic', GITHUB_SECRET: 'synthetic',
            GOOGLE_CLIENT_ID: 'synthetic', GOOGLE_CLIENT_SECRET: 'synthetic', FACEBOOK_CLIENT_ID: 'synthetic', FACEBOOK_CLIENT_SECRET: 'synthetic',
            CLOUDINARY_URL: 'cloudinary://synthetic-key:synthetic-secret@synthetic-cloud', NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'synthetic',
            PAYPAL_SECRET: 'synthetic', PAYPAL_OAUTH_URL: 'https://api-m.sandbox.paypal.com/v1/oauth2/token',
            PAYPAL_ORDERS_URL: 'https://api-m.sandbox.paypal.com/v2/checkout/orders', NEXT_PUBLIC_TAX_RATE: '0.21'
        }).filter(([, value]) => value !== undefined));
        const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'build', '--webpack'], { cwd: root, env, stdio: 'inherit', windowsHide: true });
        const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
        assert.equal(code, 0, 'Next build exit code');
        const manifest = JSON.parse(fs.readFileSync(path.join(root, '.next', 'prerender-manifest.json'), 'utf8'));
        assert.ok(manifest.routes['/product/kdfer-synthetic-product'], 'Synthetic product must be pre-rendered');
        console.log('PASS full Next build with loopback MongoDB fixture and synthetic product');
    } finally {
        await mongoose.disconnect();
        for (const file of created) fs.unlinkSync(file);
    }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
