const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { Writable, Readable } = require('stream');

// Isolate the SDK from all production configuration. All HTTP is mocked.
delete process.env.CLOUDINARY_URL;
const originalHttps = https.request;
const originalHttp = http.request;
const requests = [];
http.request = () => { throw new Error('Unexpected HTTP request'); };
https.request = (options, callback) => {
    assert.equal(options.hostname, 'api.cloudinary.com');
    assert.equal(options.method, 'POST');
    assert.match(options.path, /^\/v1_1\/synthetic-cloud\/image\/(upload|destroy)$/);
    const chunks = [];
    const request = new Writable({
        write(chunk, encoding, done) { chunks.push(Buffer.from(chunk)); done(); },
        final(done) {
            requests.push({ path: options.path, body: Buffer.concat(chunks).toString() });
            const payload = options.path.endsWith('/upload')
                ? { secure_url: 'https://example.invalid/synthetic.png', public_id: 'synthetic-image' }
                : { result: 'ok' };
            const response = Readable.from([JSON.stringify(payload)]);
            response.statusCode = 200;
            callback(response);
            done();
        },
    });
    request.setTimeout = () => request;
    request.abort = () => request.destroy();
    return request;
};

async function run() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdfer-sdk-test-'));
    const file = path.join(dir, 'synthetic.png');
    try {
        fs.writeFileSync(file, 'synthetic-file-contents');
        const cloudinary = require('cloudinary').v2;
        cloudinary.config({ cloud_name: 'synthetic-cloud', api_key: 'synthetic-key', api_secret: 'synthetic-secret', secure: true, upload_prefix: 'https://api.cloudinary.com' });
        const upload = await cloudinary.uploader.upload(file);
        assert.equal(upload.secure_url, 'https://example.invalid/synthetic.png');
        assert.equal((await cloudinary.uploader.destroy('synthetic-image')).result, 'ok');
        assert.equal(requests.length, 2);
        assert.match(requests[0].body, /synthetic-file-contents/);
        assert.match(requests[1].body, /synthetic-image/);
        assert.match(requests[0].body, /name="signature"/);
        for (const dependency of ['vm2', 'pac-resolver', 'proxy-agent']) {
            assert.throws(() => require.resolve(dependency), { code: 'MODULE_NOT_FOUND' });
        }
        console.log('PASS Cloudinary local file upload/destroy with mocked HTTPS and removal of legacy proxy chain');
    } finally {
        https.request = originalHttps;
        http.request = originalHttp;
        fs.unlinkSync(file);
        fs.rmdirSync(dir);
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
