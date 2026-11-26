const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { imageMetadataMatches, validateImageContent } = require('../src/utils/imageValidation');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAALSURBVBhXY2AAAgAABQABqtXIUQAAAABJRU5ErkJggg==', 'base64');
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==', 'base64');
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
test('real PNG, JPEG/JPG and WebP fixtures keep supported image types', () => {
    assert.equal(validateImageContent(png, 'image/png', 'sample.PNG'), true);
    assert.equal(validateImageContent(jpeg, 'image/jpeg', 'sample.jpg'), true);
    assert.equal(validateImageContent(jpeg, 'image/jpeg', 'sample.jpeg'), true);
    assert.equal(validateImageContent(webp, 'image/webp', 'sample.webp'), true);
});
test('both extension and MIME must agree, not just one allowlisted value', () => {
    for (const [mime, name] of [['text/html', 'fake.png'], ['image/png', 'fake.html'], ['image/jpeg', 'fake.png'], ['image/gif', 'fake.gif'], ['image/svg+xml', 'fake.svg']]) {
        assert.equal(imageMetadataMatches(mime, name), false);
    }
});
test('forged content, renamed other formats, truncated headers and broken containers are refused', () => {
    assert.equal(validateImageContent(Buffer.from('<script>alert(1)</script>'), 'image/png', 'fake.png'), false);
    assert.equal(validateImageContent(png, 'image/jpeg', 'fake.jpg'), false);
    for (const [data, mime, name] of [[png, 'image/png', 'x.png'], [jpeg, 'image/jpeg', 'x.jpg'], [webp, 'image/webp', 'x.webp']]) {
        assert.equal(validateImageContent(data.subarray(0, 12), mime, name), false);
    }
    const badCrc = Buffer.from(png); badCrc[29] ^= 1;
    assert.equal(validateImageContent(badCrc, 'image/png', 'x.png'), false);
    const badRiff = Buffer.from(webp); badRiff[4] ^= 1;
    assert.equal(validateImageContent(badRiff, 'image/webp', 'x.webp'), false);
});
function harness() {
    // Actual Multer/Busboy parsing and limits, with only file storage mocked in memory.
    const realMulter = require('multer');
    const { PassThrough } = require('node:stream');
    const configurations = [], deleted = [], contents = new Map();
    const storage = {
        _handleFile(req, file, callback) {
            const chunks = [];
            file.stream.on('data', chunk => chunks.push(chunk));
            file.stream.on('error', callback);
            file.stream.on('end', () => {
                const data = Buffer.concat(chunks);
                const path = 'new-upload/' + file.originalname;
                contents.set(path, data);
                callback(null, { path, filename: file.originalname, size: data.length });
            });
        },
        _removeFile(req, file, callback) { contents.delete(file.path); deleted.push(file.path); callback(null); },
    };
    const multer = options => { configurations.push(options); return realMulter({ ...options, storage }); };
    multer.diskStorage = options => options; multer.memoryStorage = () => ({}); multer.MulterError = realMulter.MulterError;
    const fakeFs = { existsSync: () => true, promises: {
        readFile: async path => { if (!contents.has(path)) throw Error('Unknown upload'); return contents.get(path); },
        unlink: async path => { contents.delete(path); deleted.push(path); },
    } };
    const sandbox = { module: { exports: {} }, __dirname: require('node:path').resolve(__dirname, '../src/middleware'), require: name => {
        if (name === 'fs') return fakeFs;
        if (name === 'multer') return multer;
        if (name === '../config/uploadRoot') return 'test-upload-root';
        if (name === '../utils/imageValidation') return { imageMetadataMatches, validateImageContent };
        if (name === 'path') return require('node:path');
        throw Error('Unexpected upload dependency');
    } };
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/middleware/uploadMiddleware'), 'utf8'), sandbox);
    return { configurations, deleted, run: async (name, files = []) => {
        const boundary = '----len-nha-minh-test-boundary';
        const field = name === 'handleCustomRequestImagesUpload' ? 'images' : 'image';
        const pieces = [];
        for (const file of files) {
            pieces.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + field + '"; filename="' + file.originalname + '"\r\nContent-Type: ' + file.mimetype + '\r\n\r\n'));
            pieces.push(file.buffer, Buffer.from('\r\n'));
        }
        pieces.push(Buffer.from('--' + boundary + '--\r\n'));
        const body = Buffer.concat(pieces);
        const req = new PassThrough();
        req.method = 'POST';
        req.headers = { 'content-type': 'multipart/form-data; boundary=' + boundary, 'content-length': String(body.length) };
        return new Promise(resolve => {
            const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { resolve({ status: this.statusCode, body, req, next: false }); } };
            sandbox.module.exports[name](req, res, () => resolve({ status: 200, req, next: true }));
            req.end(body);
        });
    } };
}
const file = (name, buffer = png, mime = 'image/png') => ({ path: 'new-upload/' + name, filename: name, originalname: name, mimetype: mime, buffer });
test('all four upload endpoints pass supported image metadata unchanged to their controllers', async () => {
    for (const name of ['handleCustomRequestImagesUpload', 'handleDesignSampleUpload', 'handleProductImageUpload', 'handleCategoryImageUpload']) {
        const h = harness(); const input = file('sample.png'); const result = await h.run(name, [input]);
        assert.equal(result.next, true); assert.equal(result.status, 200);
        assert.equal((result.req.file || result.req.files[0]).path, input.path); assert.equal(h.deleted.length, 0);
        assert.ok(h.configurations.every(config => config.limits.fileSize === 5 * 1024 * 1024));
    }
});
test('fake image content prevents controller invocation; removes only the current newly uploaded files', async () => {
    const h = harness();
    const inputs = [file('valid.png'), file('forged.png', Buffer.from('not an image'))];
    const result = await h.run('handleCustomRequestImagesUpload', inputs);
    assert.equal(result.status, 400); assert.equal(result.next, false); assert.equal(result.req.files, undefined);
    assert.deepEqual(h.deleted.sort(), inputs.map(file => file.path).sort());
});
test('reference image count stays five, other uploads stay single, oversize images still return 400', async () => {
    const h = harness();
    assert.equal((await h.run('handleCustomRequestImagesUpload', Array.from({ length: 5 }, (_, i) => file(i + '.png')))).next, true);
    assert.equal((await h.run('handleCustomRequestImagesUpload', Array.from({ length: 6 }, (_, i) => file(i + '.png')))).status, 400);
    assert.equal((await h.run('handleProductImageUpload', [file('a.png'), file('b.png')])).status, 400);
    const result = await h.run('handleDesignSampleUpload', [file('large.png', Buffer.alloc(5 * 1024 * 1024 + 1))]);
    assert.equal(result.status, 400); assert.match(result.body.message, /5MB/);
});
test('image-less optional uploads continue; invalid MIME is refused before content inspection', async () => {
    const h = harness(); assert.equal((await h.run('handleDesignSampleUpload')).next, true);
    const result = await h.run('handleProductImageUpload', [file('bad.png', png, 'text/plain')]);
    assert.equal(result.status, 400); assert.equal(result.next, false);
});
