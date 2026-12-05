const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { createHandmadeCloudflareKleinImageService, createHandmadeCloudflareKleinTestService, MODEL, MAX_OUTPUT_BYTES, jpegDimensions, validateReferenceImage, buildVariantPrompts, ESTIMATED_USD_PER_IMAGE } = require('../src/services/handmadeCloudflareKleinTestService');

function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const name = Buffer.from(type);
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([length, name, data, crc]);
}

function pngFixture() {
    const signature = Buffer.from('89504e470d0a1a0a', 'hex');
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(Buffer.from([0, 240, 120, 80, 255]))), pngChunk('IEND', Buffer.alloc(0))]);
}

function jpegFixture(width = 16, height = 16) {
    return Buffer.from([
        0xff,0xd8, 0xff,0xc0, 0x00,0x0b, 0x08, (height >> 8)&255,height&255, (width >> 8)&255,width&255, 1, 1,0x11,0,
        0xff,0xda, 0x00,0x08, 1,1,0,0,63,0,
        1,2,3,4,5,6,7,8,9,10, 0xff,0xd9,
    ]);
}

const validEnv = { HANDMADE_AI_ADMIN_TEST_ENABLED: 'true', CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', CLOUDFLARE_API_TOKEN: 'mock-only-token' };
const reference = { buffer: jpegFixture(), mimetype: 'image/jpeg', originalname: 'small.jpg' };

test('validates a resized JPEG and creates three Vietnamese-preserving prompt variants', () => {
    assert.deepEqual(jpegDimensions(reference.buffer), { width: 16, height: 16 });
    assert.deepEqual(validateReferenceImage(reference), { width: 16, height: 16 });
    const prompts = buildVariantPrompts('Thỏ len trắng kem mặc váy yếm xanh nhạt');
    assert.equal(prompts.length, 3);
    assert.ok(prompts.every((item) => item.prompt.includes('Thỏ len trắng kem mặc váy yếm xanh nhạt')));
    assert.equal(new Set(prompts.map((item) => item.prompt)).size, 3);
});

test('rejects oversized reference dimensions before any inference', async () => {
    const fetchImpl = async () => { assert.fail('must not call provider for invalid input'); };
    const service = createHandmadeCloudflareKleinTestService({ env: validEnv, fetchImpl, timeoutMs: 1000 });
    await assert.rejects(service.generate({ description: 'Túi len', referenceImage: { ...reference, buffer: jpegFixture(512, 300) } }), { code: 'AI_REFERENCE_RESIZE_REQUIRED' });
});

test('posts three sequential multipart requests with the reference image and distinct prompts (mock only)', async () => {
    let active = 0, maxActive = 0;
    const calls = [];
    const image = pngFixture();
    const fetchImpl = async (url, init) => {
        active += 1; maxActive = Math.max(maxActive, active);
        const form = await new Request(url, init).formData();
        calls.push({ url, method: init.method, form, auth: init.headers.Authorization });
        await Promise.resolve(); active -= 1;
        return new Response(JSON.stringify({ result: { image: image.toString('base64') } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const service = createHandmadeCloudflareKleinTestService({ env: validEnv, fetchImpl, timeoutMs: 1000 });
    const result = await service.generate({ description: 'Hoa len màu hồng pastel', referenceImage: reference, requestId: 'test-request' });
    assert.equal(result.outputs.length, 3);
    assert.equal(result.partial, false);
    assert.equal(result.attempts, 3);
    assert.equal(result.estimatedCostUsd, Number((3 * ESTIMATED_USD_PER_IMAGE).toFixed(8)));
    assert.equal(maxActive, 1);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((call) => call.url.endsWith(MODEL) && call.method === 'POST'));
    assert.ok(calls.every((call) => call.form.get('prompt') && call.form.get('input_image_0') instanceof File));
    assert.ok(calls.every((call) => call.form.get('input_image_0').size === reference.buffer.length));
    assert.equal(new Set(calls.map((call) => call.form.get('prompt'))).size, 3);
    assert.ok(calls.every((call) => call.form.get('width') === '1024' && call.form.get('height') === '1024'));
    assert.ok(calls.every((call) => call.auth === `Bearer ${validEnv.CLOUDFLARE_API_TOKEN}`));
});

test('shared FLUX.2 reference service is independent of the admin test flag (mock only)', async () => {
    let calls = 0;
    const service = createHandmadeCloudflareKleinImageService({
        env: { ...validEnv, HANDMADE_AI_ADMIN_TEST_ENABLED: 'false' },
        timeoutMs: 1000,
        fetchImpl: async (url, init) => {
            calls += 1;
            const form = await new Request(url, init).formData();
            assert.ok(form.get('input_image_0') instanceof File);
            assert.equal(form.get('input_image_0').size, reference.buffer.length);
            return new Response(JSON.stringify({ result: { image: pngFixture().toString('base64') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
    });
    const result = await service.generate({ description: 'Túi len màu kem', referenceImage: reference });
    assert.equal(result.outputs.length, 3);
    assert.equal(calls, 3);
});

test('stops after a later mocked quota failure and returns already generated sample(s)', async () => {
    let calls = 0;
    const image = pngFixture();
    const fetchImpl = async () => {
        calls += 1;
        if (calls === 2) return new Response(JSON.stringify({ errors: [{ code: 3036, message: 'quota' }] }), { status: 429, headers: { 'content-type': 'application/json' } });
        return new Response(JSON.stringify({ result: { image: image.toString('base64') } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const result = await createHandmadeCloudflareKleinTestService({ env: validEnv, fetchImpl, timeoutMs: 1000 }).generate({ description: 'Túi len màu kem', referenceImage: reference });
    assert.equal(calls, 2);
    assert.equal(result.outputs.length, 1);
    assert.equal(result.partial, true);
    assert.equal(result.failure.code, 'AI_PROVIDER_LIMIT');
    assert.equal(result.attempts, 2);
});

test('rejects an oversized streamed provider response before buffering it fully', async () => {
    let canceled = false;
    const body = new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(MAX_OUTPUT_BYTES + 1)); },
        cancel() { canceled = true; },
    });
    const service = createHandmadeCloudflareKleinTestService({
        env: validEnv,
        fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        timeoutMs: 1000,
    });
    await assert.rejects(
        service.generate({ description: 'Túi len', referenceImage: reference }),
        { code: 'AI_OUTPUT_TOO_LARGE', attempts: 1 },
    );
    assert.equal(canceled, true);
});

test('maps mocked provider auth, quota, validation and service failures without exposing raw provider text', async () => {
    const cases = [
        { status: 401, payload: { errors: [{ code: 10000, message: 'private scope details' }] }, code: 'AI_PROVIDER_ACCESS', mappedStatus: 503, diagnosticCode: 'CLOUDFLARE_TOKEN_SCOPE_REQUIRED' },
        { status: 401, payload: { errors: [{ code: 1000, message: 'private token details' }] }, code: 'AI_PROVIDER_AUTH_FAILED', mappedStatus: 503, diagnosticCode: 'CLOUDFLARE_TOKEN_REJECTED' },
        { status: 403, payload: { errors: [{ code: 5035, message: 'private plan details' }] }, code: 'AI_MODEL_PLAN_REQUIRED', mappedStatus: 503, diagnosticCode: 'CLOUDFLARE_MODEL_PLAN_REQUIRED' },
        { status: 403, payload: { errors: [{ code: 7000, message: 'private access details' }] }, code: 'AI_PROVIDER_ACCESS', mappedStatus: 503, diagnosticCode: 'CLOUDFLARE_ACCESS_DENIED' },
        { status: 429, payload: { errors: [{ code: 3036, message: 'daily free allocation exhausted' }] }, code: 'AI_PROVIDER_LIMIT', mappedStatus: 429, diagnosticCode: 'CLOUDFLARE_DAILY_QUOTA' },
        { status: 400, payload: { errors: [{ code: 5006, message: 'private validation details' }] }, code: 'AI_PROVIDER_REJECTED', mappedStatus: 502, diagnosticCode: 'CLOUDFLARE_BAD_REQUEST' },
        { status: 404, payload: { errors: [{ code: 3042, message: 'private unknown-model details' }] }, code: 'AI_PROVIDER_FAILED', mappedStatus: 502, diagnosticCode: 'CLOUDFLARE_UNKNOWN_ERROR' },
        { status: 503, payload: { errors: [{ code: 9000, message: 'private service details' }] }, code: 'AI_PROVIDER_UNAVAILABLE', mappedStatus: 503, diagnosticCode: 'CLOUDFLARE_PROVIDER_ERROR' },
    ];
    for (const scenario of cases) {
        const service = createHandmadeCloudflareKleinTestService({
            env: validEnv,
            timeoutMs: 1000,
            fetchImpl: async () => new Response(JSON.stringify(scenario.payload), { status: scenario.status, headers: { 'content-type': 'application/json' } }),
        });
        await assert.rejects(
            service.generate({ description: 'Túi len', referenceImage: reference }),
            (error) => error.code === scenario.code && error.status === scenario.mappedStatus && error.attempts === 1
                && error.providerHttpStatus === scenario.status
                && error.diagnosticCode === scenario.diagnosticCode
                && !error.message.includes('private'),
        );
    }
});

test('feature flag defaults off and causes zero provider calls', async () => {
    let calls = 0;
    const service = createHandmadeCloudflareKleinTestService({ env: { ...validEnv, HANDMADE_AI_ADMIN_TEST_ENABLED: 'false' }, fetchImpl: async () => { calls += 1; } });
    await assert.rejects(service.generate({ description: 'Túi len', referenceImage: reference }), { code: 'AI_ADMIN_TEST_DISABLED' });
    assert.equal(calls, 0);
});
