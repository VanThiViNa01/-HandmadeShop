const test = require('node:test');
const assert = require('node:assert/strict');
const { createImageGenerationGate, createHandmadeAiPreviewController, createHandmadeAiQuotaStatusController, translateHandmadeText, buildHandmadeImagePrompt } = require('../src/controllers/handmadeAiPreviewController');
const { FAILURE_COOLDOWN_MS } = require('../src/services/handmadeAiGenerationQuota');
const { buildVariantPrompts } = require('../src/services/handmadeCloudflareKleinTestService');

function response() {
    return { statusCode: 200, headers: {}, status(code) { this.statusCode = code; return this; }, set(name, value) { this.headers[name] = value; }, json(value) { this.body = value; return this; } };
}

function jpegFixture(width = 16, height = 16) {
    return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, (height >> 8) & 255, height & 255, (width >> 8) & 255, width & 255, 1, 1, 0x11, 0,
        0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 63, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0xff, 0xd9]);
}

function quotaFixture() {
    const state = new Map();
    return { create: () => ({
        status(userId, now) {
            const entry = state.get(String(userId)) || {};
            const active = [...state.values()].find((candidate) => candidate.inFlight);
            const successes = (entry.successTimestamps || []).filter(successAt => now < successAt + 24 * 60 * 60 * 1000);
            const remaining = Math.max(0, 3 - successes.length);
            if (successes.length >= 3) return { allowed: false, code: 'AI_GENERATION_LIMIT', successCount: 3, remaining: 0, max: 3, retryAfterSeconds: Math.ceil((Math.min(...successes.map(successAt => successAt + 24 * 60 * 60 * 1000)) - now) / 1000) };
            if (active) return { allowed: false, code: 'AI_GENERATION_BUSY', successCount: successes.length, remaining, max: 3, retryAfterSeconds: 1 };
            if (entry.cooldownUntil > now) return { allowed: false, code: 'AI_GENERATION_COOLDOWN', successCount: successes.length, remaining, max: 3, retryAfterSeconds: Math.ceil((entry.cooldownUntil - now) / 1000) };
            return { allowed: true, successCount: successes.length, remaining, max: 3 };
        },
        reserve(userId, now) {
            const current = this.status(userId, now);
            if (!current.allowed) return current;
            state.set(String(userId), { ...state.get(String(userId)), inFlight: true });
            return { allowed: true };
        },
        finish(userId, succeeded, now) {
            const existing = state.get(String(userId)) || {};
            state.set(String(userId), { ...existing, inFlight: false, ...(succeeded ? { successTimestamps: [...(existing.successTimestamps || []), now], cooldownUntil: 0 } : { cooldownUntil: now + FAILURE_COOLDOWN_MS }) });
        },
    }) };
}

const enabledEnv = { HANDMADE_AI_ENABLED: 'true', HANDMADE_AI_PROVIDER: 'cloudflare-workers-ai', HANDMADE_AI_QUOTA_APPROVED: 'true', CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', CLOUDFLARE_API_TOKEN: 'cf_test_only' };

test('customer quota status reports only that account quota and does not invoke AI', () => {
    const handler = createHandmadeAiQuotaStatusController({ quotaStore: { status(userId) { assert.equal(userId, '14'); return { allowed: true, successCount: 2, remaining: 1, max: 3 }; } } });
    const res = response();
    handler({ user: { id: 14, role: 'customer' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.deepEqual(res.body.data, { used: 2, remaining: 1, max: 3, windowHours: 24 });
});

test('customer quota status rejects non-customer users', () => {
    const handler = createHandmadeAiQuotaStatusController({ quotaStore: { status() { throw new Error('must not read'); } } });
    const res = response();
    handler({ user: { id: 1, role: 'admin' } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'CUSTOMER_ONLY');
});

test('tracks in-flight work separately and blocks only after three successful turns across gate instances', (t) => {
    let now = 1000;
    const fixture = quotaFixture(() => now);
    const gate = createImageGenerationGate({ env: enabledEnv, now: () => now, quotaStore: fixture.create() });
    const req = { user: { id: 14, role: 'customer' }, body: { product_type: 'Túi len', description: 'Túi len màu kem' } };
    const first = response(); let passed = false;
    gate(req, first, () => { passed = true; });
    assert.equal(passed, true);
    const second = response();
    gate({ ...req }, second, () => {});
    assert.equal(second.statusCode, 429);
    assert.equal(second.body.code, 'AI_GENERATION_BUSY');
    const afterRestartWhileRunning = createImageGenerationGate({ env: enabledEnv, now: () => now, quotaStore: fixture.create() });
    const otherCustomer = response();
    afterRestartWhileRunning({ ...req, user: { id: 99, role: 'customer' } }, otherCustomer, () => {});
    assert.equal(otherCustomer.body.code, 'AI_GENERATION_BUSY');
    req.finishAiGeneration(true);

    const afterReload = createImageGenerationGate({ env: enabledEnv, now: () => now, quotaStore: fixture.create() });
    for (let turn = 1; turn < 3; turn += 1) {
        const nextReq = { ...req };
        const nextResponse = response();
        let passed = false;
        afterReload(nextReq, nextResponse, () => { passed = true; });
        assert.equal(passed, true);
        nextReq.finishAiGeneration(true);
    }
    const blocked = response();
    afterReload(req, blocked, () => {});
    assert.equal(blocked.body.code, 'AI_GENERATION_LIMIT');
    assert.equal(blocked.body.quota.remaining, 0);
    now += 24 * 60 * 60 * 1000 + 1;
    const allowed = response(); let retried = false;
    afterReload(req, allowed, () => { retried = true; });
    assert.equal(retried, true);
});

test('a fully failed generation gets a persistent five-minute cooldown, not a 24-hour quota', async (t) => {
    let now = 50_000;
    const fixture = quotaFixture(() => now);
    const gate = createImageGenerationGate({ env: enabledEnv, now: () => now, quotaStore: fixture.create() });
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate() { throw Object.assign(new Error('Dịch vụ tạo ảnh quá thời gian chờ.'), { code: 'AI_PROVIDER_TIMEOUT', status: 504 }); } },
        store: {},
    });
    const req = { user: { id: 25, role: 'customer' }, body: { description: 'Túi len', product_type: 'Túi len' }, files: [] };
    const first = response(); let nextHandler;
    gate(req, first, () => { nextHandler = handler; });
    await nextHandler(req, first);
    assert.equal(first.statusCode, 504);
    assert.equal(first.body.code, 'AI_PROVIDER_TIMEOUT');
    assert.match(first.body.message, /Dịch vụ tạo ảnh quá thời gian chờ/);

    const afterReload = createImageGenerationGate({ env: enabledEnv, now: () => now, quotaStore: fixture.create() });
    const blocked = response();
    afterReload(req, blocked, () => {});
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.body.code, 'AI_GENERATION_COOLDOWN');
    assert.equal(blocked.headers['Retry-After'], String(FAILURE_COOLDOWN_MS / 1000));
    now += FAILURE_COOLDOWN_MS + 1;
    const allowed = response(); let passedAgain = false;
    afterReload(req, allowed, () => { passedAgain = true; });
    assert.equal(passedAgain, true);
    req.releaseAiGenerationLock();
});

test('generates text-only candidates with distinct prompts that preserve required part colors', async () => {
    const reference = { originalname: 'bag.png', mimetype: 'image/png', buffer: Buffer.from('reference bytes') };
    let request; let outcome;
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate(options) { request = options; return { items: [{ buffer: Buffer.from('provider image'), ext: '.png', seed: 7, prompt: 'verified prompt' }], partial: true, code: 'AI_QUOTA_EXHAUSTED', message: 'quota ended after the first image' }; } },
        store: { async savePreview(userId, items) { assert.equal(userId, 14); assert.equal(items.length, 1); return { id: '8d1b6437-79ed-4871-8b7e-1c054f9c35cd', options: [{ index: 0, image_url: '/uploads/ai-previews/preview.png', seed: 7, prompt: 'verified prompt' }] }; } },
    });
    const req = { user: { id: 14, role: 'customer' }, body: { description: 'Túi len móc tay', product_type: 'Túi len', color: 'Kem', size: '20 cm', image_count: '1' }, files: [], aiPreviewImageCount: 0, finishAiGeneration(value) { outcome = value; } };
    const res = response();
    await handler(req, res);
    assert.equal(res.statusCode, 201);
    assert.equal(Object.hasOwn(request, 'referenceFiles'), false);
    assert.match(request.prompt, /Faithful product photo of one crocheted bag/);
    assert.match(request.prompt, /English interpretation: crocheted bag hand-crocheted/);
    assert.match(request.prompt, /Mandatory colors exactly as requested: Kem \(cream\)/);
    assert.ok(Array.isArray(request.prompts));
    assert.equal(request.prompts.length, 3);
    assert.equal(new Set(request.prompts).size, 3);
    assert.match(request.prompts[0], /Option 1 — closest match/);
    assert.match(request.prompts[1], /Option 2 — gentle variation/);
    assert.match(request.prompts[2], /Option 3 — creative presentation/);
    assert.ok(request.prompts.every((prompt) => /Mandatory colors exactly as requested: Kem \(cream\)/.test(prompt)));
    assert.ok(request.prompts.every((prompt) => prompt.length <= 2048));
    assert.equal(request.count, 3);
    assert.ok(request.prompt.length <= 2048);
    assert.equal(res.body.data.options[0].image_url, '/uploads/ai-previews/preview.png');
    assert.equal(res.body.data.partial, true);
    assert.match(res.body.message, /quota ended after the first image/);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.equal(outcome, true);
});

test('reference-image requests use the reference model and retain all three distinct variant prompts', async () => {
    let request;
    const handler = createHandmadeAiPreviewController({
        referenceImageService: { async generate(options) { request = options; return { outputs: [0, 1, 2].map((index) => ({ buffer: Buffer.from(`image-${index}`), ext: '.jpg', prompt: options.description })) }; } },
        imageService: { async generate() { assert.fail('text-only path must not run with a reference image'); } },
        store: { async savePreview(_userId, items) { return { id: 'preview', options: items.map((_item, index) => ({ index, image_url: `/preview-${index}.jpg` })) }; } },
    });
    const res = response();
    const file = { originalname: 'reference.jpg', mimetype: 'image/jpeg', buffer: jpegFixture() };
    await handler({
        user: { id: 14, role: 'customer' },
        body: { description: 'Chú cua len thân đỏ, càng đỏ, hai cuống mắt trắng với đồng tử đen, yếm xanh dương nhạt và chi tiết vàng.', product_type: 'Thú len', color: 'thân đỏ, càng đỏ, cuống mắt trắng, đồng tử đen, yếm xanh dương nhạt, chi tiết vàng' },
        file, aiPreviewImageCount: 1,
    }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(request.referenceImage, file);
    assert.match(request.description, /Chú cua len thân đỏ, càng đỏ, hai cuống mắt trắng với đồng tử đen, yếm xanh dương nhạt và chi tiết vàng/);
    assert.equal(res.body.data.options.length, 3);
    const prompts = buildVariantPrompts(request.description).map(({ prompt }) => prompt);
    assert.equal(new Set(prompts).size, 3);
    assert.ok(prompts.every((prompt) => /body red, claws red, two eye stalks white with pupils black, pinafore pale blue and details yellow/.test(prompt)));
    assert.ok(prompts.every((prompt) => /written customer requirements are mandatory and are the source of truth/.test(prompt)));
});

test('does not call the provider when the customer description is missing', async () => {
    let called = false;
    const handler = createHandmadeAiPreviewController({ imageService: { async generate() { called = true; } }, store: {} });
    const req = { user: { id: 14, role: 'customer' }, body: { description: '', product_type: 'Túi len' }, files: [] };
    const res = response();
    await handler(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(called, false);
});

test('caps the provider prompt at the Cloudflare model limit while retaining the idea and crochet context', async () => {
    let prompt;
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate(options) { prompt = options.prompt; return { items: [{ buffer: Buffer.from('image'), ext: '.png' }] }; } },
        store: { async savePreview() { return { id: 'preview', options: [{ index: 0, image_url: '/preview.png' }] }; } },
    });
    const res = response();
    await handler({ user: { id: 9, role: 'customer' }, body: { product_type: 'Túi len', description: 'x'.repeat(2000), color: 'Kem', size: '20 cm' } }, res);
    assert.equal(res.statusCode, 201);
    assert.ok(prompt.length <= 2048);
    assert.match(prompt, /Mandatory customer description in Vietnamese \(preserve every stated detail\): x+/);
    assert.match(prompt, /Treat the customer description as mandatory and authoritative/);
    assert.match(prompt, /neutral background/);
});

test('translates and preserves the requested crochet animal, colors, and clothing without adding product details', () => {
    const description = 'thú bông thỏ len màu trắng kem, mặc váy yếm xanh nhạt';
    const prompt = buildHandmadeImagePrompt({ description, productType: 'Thú len', color: 'trắng kem', size: '20 cm' });
    assert.match(translateHandmadeText(description), /crocheted rabbit plush toy color cream-white, wearing light-blue pinafore dress/);
    assert.match(prompt, /crocheted animal plush toy/);
    assert.match(prompt, /Main subject: rabbit, not a human doll/);
    assert.match(prompt, /cream-white/);
    assert.match(prompt, /light-blue pinafore dress/);
    assert.match(prompt, /Mandatory size exactly as requested: 20 cm/);
    assert.match(prompt, /Do not replace colors, omit details, or invent/);
    assert.doesNotMatch(prompt, /flower|extra bow|hat/);
    assert.ok(prompt.length <= 2048);
});

test('preserves explicit colors by product part and asks for clarification before reserving quota on contradictions', () => {
    let reservationCalls = 0;
    const req = {
        user: { id: 14, role: 'customer' },
        body: { product_type: 'Thú len', description: 'Chú cua len thân đỏ, càng đỏ, hai cuống mắt trắng với đồng tử đen, yếm xanh dương nhạt và chi tiết vàng; thân trắng.' },
    };
    const res = response();
    createImageGenerationGate({
        env: enabledEnv,
        now: () => 1000,
        quotaStore: {
            status() { return { allowed: true, successCount: 0, remaining: 3, max: 3 }; },
            reserve() { reservationCalls += 1; return { allowed: true }; },
        },
    })(req, res, () => assert.fail('conflicting colors must be clarified before generation'));
    assert.equal(res.statusCode, 422);
    assert.equal(res.body.code, 'AI_DESIGN_DETAILS_CONFLICT');
    assert.equal(res.body.clarification_required, true);
    assert.match(res.body.message, /thân/);
    assert.equal(reservationCalls, 0);

    const prompt = buildHandmadeImagePrompt({
        description: 'Chú cua len thân đỏ, càng đỏ, hai cuống mắt trắng với đồng tử đen, yếm xanh dương nhạt và các chi tiết màu vàng.',
        productType: 'Thú len',
        color: 'thân đỏ, càng đỏ, cuống mắt trắng, đồng tử đen, yếm xanh dương nhạt, chi tiết vàng',
    });
    assert.match(prompt, /Mandatory customer description in Vietnamese/);
    assert.match(prompt, /body red, claws red, two eye stalks white with pupils black, pinafore pale blue and the yellow details/);
    assert.match(prompt, /Mandatory colors exactly as requested: thân đỏ, càng đỏ/);
});

test('rejects the legacy provider and missing Cloudflare credentials before reserving a generation', (t) => {
    const fixture = quotaFixture(() => 1000);
    const req = { user: { id: 81, role: 'customer' }, body: { description: 'Túi len', product_type: 'Túi len' } };
    const legacy = response();
    createImageGenerationGate({ env: { ...enabledEnv, HANDMADE_AI_PROVIDER: 'huggingface-gradio' }, now: () => 1000, quotaStore: fixture.create() })(req, legacy, () => assert.fail('legacy provider must be disabled'));
    assert.equal(legacy.statusCode, 503);
    assert.equal(legacy.body.code, 'AI_PROVIDER_NOT_CONFIGURED');
    const missing = response();
    createImageGenerationGate({ env: { ...enabledEnv, CLOUDFLARE_API_TOKEN: '' }, now: () => 1000, quotaStore: fixture.create() })(req, missing, () => assert.fail('missing credentials must be rejected'));
    assert.equal(missing.statusCode, 503);
    assert.equal(missing.body.code, 'AI_CLOUDFLARE_CONFIG_REQUIRED');
});

test('logs correlated provider diagnostics without raw errors, prompts, tokens, cookies, or signed URLs', async () => {
    const rawProviderMessage = 'daily free allocation exhausted for private customer prompt cf_fake_secret; cookie=session-secret https://example.test/image?signature=private';
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate() {
            throw Object.assign(new Error(rawProviderMessage), {
                code: 'AI_QUOTA_EXHAUSTED', status: 429, providerHttpStatus: 503,
                providerStage: 'inference', providerCode: 3036,
                diagnosticCode: 'CLOUDFLARE_DAILY_QUOTA', errorCategory: 'quota',
            });
        } },
        store: {},
    });
    const req = {
        user: { id: 44, role: 'customer' },
        body: { description: 'private crochet prompt', product_type: 'Túi len' },
        aiGenerationRequestId: 'mock-request-id', aiGenerationStartedAt: Date.now() - 25,
        releaseAiGenerationLock() {},
    };
    const logs = [];
    const originalInfo = console.info;
    console.info = (value) => logs.push(JSON.parse(value));
    try {
        await handler(req, response());
    } finally {
        console.info = originalInfo;
    }
    const failed = logs.find((entry) => entry.stage === 'request-failed');
    assert.ok(failed);
    assert.equal(failed.event, 'handmade_ai');
    assert.equal(failed.requestId, 'mock-request-id');
    assert.ok(Number.isFinite(Date.parse(failed.timestamp)));
    assert.ok(Number.isInteger(failed.elapsedMs));
    assert.equal(failed.httpStatus, 429);
    assert.equal(failed.providerHttpStatus, 503);
    assert.equal(failed.providerStage, 'inference');
    assert.equal(failed.providerCode, 3036);
    assert.equal(failed.diagnosticCode, 'CLOUDFLARE_DAILY_QUOTA');
    assert.equal(failed.errorCategory, 'quota');
    assert.doesNotMatch(JSON.stringify(logs), /private customer prompt|private crochet prompt|cf_fake_secret|session-secret|signature=private|daily free allocation/i);
});

test('an empty provider result keeps the five-minute failure cooldown and does not count as a successful daily turn', async (t) => {
    let now = 80_000;
    const fixture = quotaFixture(() => now);
    const quota = fixture.create();
    const gate = createImageGenerationGate({ env: enabledEnv, now: () => now, quotaStore: quota });
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate({ count }) { assert.equal(count, 3); return { items: [], partial: true }; } },
        store: { async savePreview() { assert.fail('must not save an empty result'); } },
    });
    const req = { user: { id: 37, role: 'customer' }, body: { description: 'Túi len', product_type: 'Túi len', image_count: '1' }, files: [] };
    const res = response();
    gate(req, res, () => {});
    await handler(req, res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.code, 'AI_INVALID_RESPONSE');
    assert.equal(quota.status('37', now).code, 'AI_GENERATION_COOLDOWN');

    const blocked = response();
    gate({ ...req, user: { id: 37, role: 'customer' } }, blocked, () => {});
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.body.code, 'AI_GENERATION_COOLDOWN');
    assert.notEqual(blocked.body.code, 'AI_GENERATION_LIMIT');
    now += FAILURE_COOLDOWN_MS + 1;
    const allowed = response();
    let passed = false;
    const retryReq = { ...req, user: { id: 37, role: 'customer' } };
    gate(retryReq, allowed, () => { passed = true; });
    assert.equal(passed, true);
    retryReq.releaseAiGenerationLock();
});
