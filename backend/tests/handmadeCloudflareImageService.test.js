const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandmadeCloudflareImageService, classifyCloudflareError, MODEL, MAX_PROMPT_LENGTH } = require('../src/services/handmadeCloudflareImageService');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const env = {
    HANDMADE_AI_ENABLED: 'true',
    HANDMADE_AI_PROVIDER: 'cloudflare-workers-ai',
    HANDMADE_AI_QUOTA_APPROVED: 'true',
    CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    CLOUDFLARE_API_TOKEN: 'mock-secret-token',
};
const imageResponse = () => new Response(JSON.stringify({ success: true, result: { image: png.toString('base64') } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
});

test('sends at most three sequential minimal Cloudflare inferences and validates base64 image output', async () => {
    const requests = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const service = createHandmadeCloudflareImageService({
        env,
        fetchImpl: async (url, options) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 2));
            requests.push({ url, options, body: JSON.parse(options.body) });
            inFlight -= 1;
            return imageResponse();
        },
    });
    const result = await service.generate({ prompt: 'Handmade crochet bag', count: 3, requestId: 'mock-cf-request' });
    assert.equal(requests.length, 3);
    assert.equal(maxInFlight, 1);
    assert.ok(requests.every(({ url }) => url === `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${MODEL}`));
    assert.ok(requests.every(({ options }) => options.method === 'POST' && options.headers.Authorization === `Bearer ${env.CLOUDFLARE_API_TOKEN}`));
    assert.ok(requests.every(({ body }) => body.prompt === 'Handmade crochet bag' && body.steps === 4));
    assert.ok(requests.every(({ body }) => Object.keys(body).sort().join(',') === 'prompt,steps'));
    assert.equal(result.items.length, 3);
    assert.ok(result.items.every((item) => item.seed === null));
    assert.equal(result.items[0].mime, 'image/png');
    assert.deepEqual(result.items[0].buffer, png);
    assert.equal(result.partial, false);
});

test('sends each distinct text-only variant prompt while preserving the required colors', async () => {
    const requests = [];
    const prompts = [
        'Option 1 closest match. Crochet crab: red body, red claws, white eye stalks with black pupils, pale blue bib, yellow details.',
        'Option 2 gentle pose variation. Crochet crab: red body, red claws, white eye stalks with black pupils, pale blue bib, yellow details.',
        'Option 3 side view variation. Crochet crab: red body, red claws, white eye stalks with black pupils, pale blue bib, yellow details.',
    ];
    const service = createHandmadeCloudflareImageService({
        env,
        fetchImpl: async (_url, options) => {
            requests.push(JSON.parse(options.body));
            return imageResponse();
        },
    });
    const result = await service.generate({ prompt: prompts[0], prompts, count: 3 });
    assert.deepEqual(requests.map(({ prompt }) => prompt), prompts);
    assert.equal(result.items.length, 3);
    assert.ok(requests.every(({ prompt }) => /red body, red claws, white eye stalks with black pupils, pale blue bib, yellow details/.test(prompt)));
});

test('stops after a later quota failure, keeps prior valid images, and does not retry', async () => {
    let calls = 0;
    const service = createHandmadeCloudflareImageService({
        env,
        fetchImpl: async () => {
            calls += 1;
            return calls === 1 ? imageResponse() : new Response(JSON.stringify({ success: false, errors: [{ code: 3036, message: 'daily free allocation exhausted' }] }), { status: 429, headers: { 'content-type': 'application/json' } });
        },
    });
    const result = await service.generate({ prompt: 'Crochet flower', count: 3 });
    assert.equal(calls, 2);
    assert.equal(result.items.length, 1);
    assert.equal(result.partial, true);
    assert.equal(result.code, 'AI_QUOTA_EXHAUSTED');
    assert.match(result.message, /Hạn mức AI miễn phí/);
});

test('rejects invalid prompt and malformed image data before returning an option', async () => {
    let calls = 0;
    const service = createHandmadeCloudflareImageService({ env, fetchImpl: async () => { calls += 1; return new Response('{"success":true,"result":{"image":"bm90LWltYWdl"}}', { status: 200, headers: { 'content-type': 'application/json' } }); } });
    await assert.rejects(service.generate({ prompt: 'x'.repeat(MAX_PROMPT_LENGTH + 1) }), { code: 'AI_PROMPT_INVALID' });
    assert.equal(calls, 0);
    await assert.rejects(service.generate({ prompt: 'bag', count: 1 }), { code: 'AI_OUTPUT_INVALID' });
    assert.equal(calls, 1);
});

test('maps quota, capacity, auth, plan, rate limit, input, timeout and provider errors distinctly', () => {
    assert.equal(classifyCloudflareError({ status: 429, codes: [3036] }).code, 'AI_QUOTA_EXHAUSTED');
    assert.equal(classifyCloudflareError({ status: 429, codes: [3040] }).code, 'AI_PROVIDER_BUSY');
    assert.equal(classifyCloudflareError({ status: 401 }).code, 'AI_PROVIDER_AUTH_FAILED');
    const tokenRejected = classifyCloudflareError({ status: 401, codes: [1000] });
    assert.equal(tokenRejected.code, 'AI_PROVIDER_AUTH_FAILED');
    assert.equal(tokenRejected.diagnosticCode, 'CLOUDFLARE_AUTH_FAILED');
    const tokenScope = classifyCloudflareError({ status: 401, codes: [10000] });
    assert.equal(tokenScope.code, 'AI_ACCESS_DENIED');
    assert.equal(tokenScope.diagnosticCode, 'CLOUDFLARE_TOKEN_SCOPE_REQUIRED');
    assert.equal(classifyCloudflareError({ status: 403, codes: [5035] }).code, 'AI_MODEL_PLAN_REQUIRED');
    assert.equal(classifyCloudflareError({ status: 403 }).code, 'AI_ACCESS_DENIED');
    assert.equal(classifyCloudflareError({ status: 429 }).code, 'AI_RATE_LIMITED');
    assert.equal(classifyCloudflareError({ status: 400 }).code, 'AI_PROVIDER_REQUEST_REJECTED');
    assert.equal(classifyCloudflareError({ status: 408, codes: [3007] }).code, 'AI_PROVIDER_TIMEOUT');
    assert.equal(classifyCloudflareError({ status: 503 }).code, 'AI_PROVIDER_UNAVAILABLE');
});

test('does not blame the customer prompt for an unclassified Cloudflare HTTP 400 and logs only safe hints', async () => {
    const logs = [];
    const oldInfo = console.info;
    console.info = (line) => logs.push(JSON.parse(String(line)));
    try {
        const service = createHandmadeCloudflareImageService({
            env,
            fetchImpl: async () => new Response(JSON.stringify({
                success: false,
                errors: [{ code: 1001, message: 'Unknown model configuration for private prompt: custom customer words' }],
            }), { status: 400, headers: { 'content-type': 'application/json' } }),
        });
        await assert.rejects(service.generate({ prompt: 'customer description', count: 1 }), (error) => {
            assert.equal(error.code, 'AI_PROVIDER_REQUEST_REJECTED');
            assert.equal(error.status, 502);
            assert.equal(error.providerHttpStatus, 400);
            assert.equal(error.providerCode, '1001');
            assert.equal(error.providerMessageHint, 'model_configuration');
            assert.doesNotMatch(error.message, /description|prompt|Unknown model/);
            return true;
        });
    } finally {
        console.info = oldInfo;
    }
    const serialized = JSON.stringify(logs);
    assert.match(serialized, /"providerHttpStatus":400/);
    assert.match(serialized, /"providerCode":"1001"/);
    assert.match(serialized, /"providerMessageHint":"model_configuration"/);
    assert.doesNotMatch(serialized, /private prompt|customer words|Unknown model configuration/);
});

test('reproduces HTTP 400/code 5006 with the minimal payload and preserves only safe diagnostics', async () => {
    let sentBody;
    const logs = [];
    const oldInfo = console.info;
    console.info = (line) => logs.push(JSON.parse(String(line)));
    try {
        const service = createHandmadeCloudflareImageService({
            env,
            fetchImpl: async (_url, options) => {
                sentBody = JSON.parse(options.body);
                return new Response(JSON.stringify({ success: false, errors: [{ code: 5006, message: 'Request validation failed for an internal field' }] }), {
                    status: 400,
                    headers: { 'content-type': 'application/json' },
                });
            },
        });
        await assert.rejects(service.generate({ prompt: 'private customer description', count: 1 }), (error) => {
            assert.equal(error.code, 'AI_PROVIDER_REQUEST_REJECTED');
            assert.equal(error.providerHttpStatus, 400);
            assert.equal(error.providerCode, '5006');
            assert.equal(error.providerMessageHint, 'request_validation');
            assert.doesNotMatch(error.message, /description|internal field/);
            return true;
        });
    } finally {
        console.info = oldInfo;
    }
    assert.deepEqual(Object.keys(sentBody).sort(), ['prompt', 'steps']);
    assert.equal(sentBody.steps, 4);
    assert.equal(typeof sentBody.prompt, 'string');
    const serialized = JSON.stringify(logs);
    assert.match(serialized, /"providerHttpStatus":400/);
    assert.match(serialized, /"providerCode":"5006"/);
    assert.match(serialized, /"providerMessageHint":"request_validation"/);
    assert.doesNotMatch(serialized, /private customer description|internal field|Request validation failed/);
});

test('timeout and response diagnostics do not log provider message or credentials and do not retry', async () => {
    let calls = 0;
    const logs = [];
    const oldInfo = console.info;
    console.info = (line) => logs.push(String(line));
    try {
        const service = createHandmadeCloudflareImageService({
            env,
            fetchImpl: async () => { calls += 1; throw new DOMException('request timeout with mock-secret-token', 'TimeoutError'); },
            timeoutMs: 10,
        });
        await assert.rejects(service.generate({ prompt: 'private prompt' }), { code: 'AI_PROVIDER_TIMEOUT' });
    } finally {
        console.info = oldInfo;
    }
    assert.equal(calls, 1);
    const serialized = logs.join('\n');
    assert.match(serialized, /CLOUDFLARE_TIMEOUT/);
    assert.doesNotMatch(serialized, /mock-secret-token|private prompt|request timeout/);
});

test('configuration gate rejects invalid account IDs without making a request', async () => {
    let calls = 0;
    const service = createHandmadeCloudflareImageService({ env: { ...env, CLOUDFLARE_ACCOUNT_ID: 'not-an-account' }, fetchImpl: async () => { calls += 1; } });
    await assert.rejects(service.generate({ prompt: 'bag' }), { code: 'AI_CLOUDFLARE_CONFIG_REQUIRED' });
    assert.equal(calls, 0);
});
