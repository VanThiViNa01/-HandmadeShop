const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandmadeAdminAiTestController } = require('../src/controllers/handmadeAdminAiTestController');

function jpegFixture() {
    return Buffer.from([0xff,0xd8,0xff,0xc0,0x00,0x0b,0x08,0,16,0,16,1,1,0x11,0,0xff,0xda,0,8,1,1,0,0,63,0,1,2,3,4,5,6,7,8,9,10,0xff,0xd9]);
}
function response() {
    return {
        statusCode: 200, headers: {}, body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
        set(name, value) { if (typeof name === 'string') this.headers[name] = value; else Object.assign(this.headers, name); return this; },
        sendFile(filePath) { this.filePath = filePath; return this; },
    };
}
const enabledEnv = { HANDMADE_AI_ADMIN_TEST_ENABLED: 'true', CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', CLOUDFLARE_API_TOKEN: 'mock-only' };

test('rejects customer and anonymous access before touching ledger or image provider', async () => {
    let providerCalls = 0, ledgerCalls = 0;
    const controller = createHandmadeAdminAiTestController({
        env: enabledEnv,
        service: { generate: async () => { providerCalls += 1; } },
        ledger: { reserve: async () => { ledgerCalls += 1; }, summary: async () => ({}) },
    });
    for (const user of [undefined, { id: 4, role: 'customer' }]) {
        const res = response();
        await controller.create({ user, headers: { 'idempotency-key': 'f39865b2-8e70-4a72-93b5-1f6ebd5afbe1' }, body: { description: 'Túi len' }, file: { buffer: jpegFixture(), mimetype: 'image/jpeg', originalname: 'ref.jpg' } }, res);
        assert.equal(res.statusCode, user ? 403 : 401);
    }
    assert.equal(providerCalls, 0);
    assert.equal(ledgerCalls, 0);
});

test('disabled test mode blocks an admin request without contacting provider or reserving a run', async () => {
    let providerCalls = 0, ledgerCalls = 0;
    const controller = createHandmadeAdminAiTestController({
        env: { ...enabledEnv, HANDMADE_AI_ADMIN_TEST_ENABLED: 'false' },
        service: { generate: async () => { providerCalls += 1; } },
        ledger: { reserve: async () => { ledgerCalls += 1; }, summary: async () => ({}) },
    });
    const res = response();
    await controller.create({ user: { id: 8, role: 'admin' } }, res);
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, 'AI_ADMIN_TEST_DISABLED');
    assert.equal(providerCalls, 0);
    assert.equal(ledgerCalls, 0);
});

test('admin request uses injected mock, stores selectable options and records cost without database access', async () => {
    const calls = [];
    const controller = createHandmadeAdminAiTestController({
        env: enabledEnv,
        service: { generate: async (input) => { calls.push(input); return { outputs: [0,1,2].map((index) => ({ index, buffer: Buffer.from([index]), ext: '.png' })), partial: false, failure: null, attempts: 3 }; } },
        store: { save: async (adminId, outputs) => ({ id: 'test-preview', expiresAt: '2030-01-01T00:00:00.000Z', options: outputs.map((item, index) => ({ index, image_url: `/admin/ai-image-tests/test-preview/images/${index}` })) }) },
        ledger: { reserve: async () => ({ allowed: true, replay: false, run: { id: 'mock-run' } }), finish: async (_key, value) => ({ ...value, estimatedCostVnd: 111, estimatedCostUsd: 0.003621 }), summary: async () => ({ usedToday: 1, dailyLimit: 10, remainingBudgetVnd: 99889 }) },
    });
    const res = response();
    await controller.create({
        user: { id: 8, role: 'admin' }, get: () => 'f39865b2-8e70-4a72-93b5-1f6ebd5afbe1',
        headers: {}, body: { description: 'Thỏ len màu kem' },
        file: { buffer: jpegFixture(), mimetype: 'image/jpeg', originalname: 'reference.jpg' },
    }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].description, 'Thỏ len màu kem');
    assert.equal(calls[0].referenceImage.mimetype, 'image/jpeg');
    assert.equal(res.body.data.options.length, 3);
    assert.equal(res.body.data.estimatedCostVnd, 111);
    assert.match(res.body.data.options[1].image_url, /images\/1$/);
});

test('capability is admin-only and does not reveal Cloudflare credentials', async () => {
    const controller = createHandmadeAdminAiTestController({ env: enabledEnv, ledger: { summary: async () => ({ usedToday: 0, dailyLimit: 10 }) } });
    const denied = response();
    await controller.capability({ user: { id: 1, role: 'customer' } }, denied);
    assert.equal(denied.statusCode, 403);
    const allowed = response();
    await controller.capability({ user: { id: 8, role: 'admin' } }, allowed);
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.body.data.enabled, true);
    assert.equal(JSON.stringify(allowed.body).includes('mock-only'), false);
});

test('admin capability restores the latest owned preview without generating new images', async () => {
    let restoreCalls = 0, providerCalls = 0;
    const latestRun = { id: 'run-id', testId: 'test-id', adminId: '8', status: 'complete', attempts: 3, estimatedCostVnd: 111, finishedAt: '2026-11-05T12:00:00.000Z' };
    const controller = createHandmadeAdminAiTestController({
        env: enabledEnv,
        service: { generate: async () => { providerCalls += 1; } },
        ledger: { summary: async () => ({ usedToday: 1 }), latestPreviewForAdmin: async (adminId) => adminId === 8 ? latestRun : null },
        store: {
            TTL_MS: 30 * 60 * 1000,
            restoreLegacyPreview: async (run) => {
                restoreCalls += 1;
                assert.equal(run, latestRun);
                return { id: run.testId, runId: run.id, expiresAt: '2026-11-05T12:30:00.000Z', options: [0, 1, 2].map((index) => ({ index, image_url: `/admin/ai-image-tests/${run.testId}/images/${index}` })) };
            },
            getOwnedPreview: async () => null,
        },
    });
    const res = response();
    await controller.capability({ user: { id: 8, role: 'admin' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.latestResult.options.length, 3);
    assert.equal(res.body.data.latestResult.estimatedCostVnd, 111);
    assert.equal(restoreCalls, 1);
    assert.equal(providerCalls, 0);
});
