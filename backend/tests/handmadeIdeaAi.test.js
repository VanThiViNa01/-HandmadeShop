const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createHandmadeIdeaAiService, normalizeIdeaOutput } = require('../src/services/handmadeIdeaAiService');
const { createHandmadeIdeaAnalysisHandler, createIdeaRateLimit, customerOnly } = require('../src/controllers/handmadeIdeaController');
const { verifyToken } = require('../src/middleware/authMiddleware');

const IDEA = 'Túi len màu kem, kích thước 20 cm, số lượng 2 chiếc, ngân sách 125.000đ';
const valid = { product_type: 'Túi len', title: 'Túi len màu kem', description: 'model rewrite', color: 'kem', size: '20 cm', quantity: 2, budget: null, desired_date: null };
function response() { return { statusCode: 200, headers: {}, status(code) { this.statusCode = code; return this; }, set(key, value) { this.headers[key] = value; return this; }, json(body) { this.body = body; return this; } }; }

test('Ollama service uses local structured output and maps budget to the existing frontend contract', async () => {
    let request;
    const analyze = createHandmadeIdeaAiService({ env: { HANDMADE_IDEA_AI_ENABLED: 'true', HANDMADE_IDEA_AI_PROVIDER: 'ollama', OLLAMA_BASE_URL: 'http://127.0.0.1:11434/', OLLAMA_MODEL: 'qwen2.5:1.5b' }, fetchImpl: async (url, options) => {
        request = { url, options };
        return { ok: true, json: async () => ({ message: { content: JSON.stringify({ ...valid, budget: 125000 }) } }) };
    } });
    const result = await analyze(IDEA);
    assert.equal(request.url, 'http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(request.options.body);
    assert.equal(body.model, 'qwen2.5:1.5b');
    assert.equal(body.stream, false);
    assert.deepEqual(body.format.properties.budget.anyOf.map(({ type }) => type), ['integer', 'null']);
    assert.equal(body.format.required.includes('budget'), true);
    assert.match(body.messages[0].content, /số thành phẩm khách đặt mua/);
    assert.match(body.messages[0].content, /quantity=1/);
    assert.equal(result.description, IDEA);
    assert.equal(result.expected_budget, 125000);
    assert.equal('budget' in result, false);
    assert.equal(result.desired_date, null);
    assert.equal('note' in result, false);
    assert.equal('Authorization' in request.options.headers, false);
    assert.equal(body.messages[1].content, IDEA);
});

test('Ollama response validation rejects extra keys and safely nulls omitted or invalid fields', async () => {
    assert.throws(() => normalizeIdeaOutput({ ...valid, extra: 'no' }, IDEA), { code: 'AI_INVALID_RESPONSE' });
    const partial = normalizeIdeaOutput({ product_type: 'unknown', quantity: '5', budget: '90000', desired_date: 'tuần sau' }, IDEA);
    assert.deepEqual(partial, { product_type: null, title: null, description: IDEA, color: null, size: null, quantity: null, expected_budget: null, desired_date: null });
});

test('normalizer distinguishes ordered flower bunches from flower components and rejects invented fields', () => {
    const idea = 'Tôi muốn một bó hoa len gồm 5 bông màu hồng';
    const interpretedAsFiveFlowers = normalizeIdeaOutput({ ...valid, product_type: 'Hoa len', color: 'hồng', quantity: 5, budget: 90000, desired_date: '2026-11-20' }, idea);
    assert.equal(interpretedAsFiveFlowers.quantity, null);
    assert.equal(interpretedAsFiveFlowers.expected_budget, null);
    assert.equal(interpretedAsFiveFlowers.desired_date, null);
    const explicitBunchCount = normalizeIdeaOutput({ ...valid, product_type: 'Hoa len', color: 'hồng', quantity: 1, budget: null, desired_date: null }, `Đặt ${idea}`);
    assert.equal(explicitBunchCount.quantity, 1);
    assert.equal(explicitBunchCount.color, 'hồng');
});

test('AI service defaults OFF and does not call Ollama when disabled', async () => {
    let calls = 0;
    for (const env of [{ HANDMADE_IDEA_AI_ENABLED: 'false' }, {}]) {
        const analyze = createHandmadeIdeaAiService({ env, fetchImpl: async () => { calls++; throw new Error('must not call'); } });
        await assert.rejects(analyze(IDEA), error => error.status === 503);
    }
    assert.equal(calls, 0);
});

test('Ollama errors and malformed JSON are surfaced without leaking internals', async () => {
    const malformed = createHandmadeIdeaAiService({ env: { HANDMADE_IDEA_AI_ENABLED: 'true' }, fetchImpl: async () => ({ ok: true, json: async () => ({ message: { content: '{bad' } }) }) });
    await assert.rejects(malformed(IDEA), { code: 'AI_INVALID_RESPONSE' });
    const unavailable = createHandmadeIdeaAiService({ env: { HANDMADE_IDEA_AI_ENABLED: 'true' }, fetchImpl: async () => { throw new Error('local internals'); } });
    await assert.rejects(unavailable(IDEA), error => error.status === 503 && !error.message.includes('local internals'));
    const missingModel = createHandmadeIdeaAiService({ env: { HANDMADE_IDEA_AI_ENABLED: 'true' }, fetchImpl: async () => ({ ok: false }) });
    await assert.rejects(missingModel(IDEA), { code: 'AI_PROVIDER_UNAVAILABLE' });
});

test('Ollama URL is restricted to loopback to keep idea text local', async () => {
    let called = false;
    const analyze = createHandmadeIdeaAiService({ env: { HANDMADE_IDEA_AI_ENABLED: 'true', OLLAMA_BASE_URL: 'https://example.com' }, fetchImpl: async () => { called = true; } });
    await assert.rejects(analyze(IDEA), { code: 'AI_OLLAMA_URL_INVALID' });
    assert.equal(called, false);
});

test('controller requires customer JWT, validates length, returns suggestions, and never requires database', async () => {
    let received = '';
    const handler = createHandmadeIdeaAnalysisHandler({ maxLength: 2000, analyzeIdea: async idea => { received = idea; return normalizeIdeaOutput({ ...valid, description: idea }, idea); } });
    const unauth = response(); await handler({ body: { idea: IDEA } }, unauth); assert.equal(unauth.statusCode, 401);
    const admin = response(); await handler({ user: { role: 'admin' }, body: { idea: IDEA } }, admin); assert.equal(admin.statusCode, 403);
    const tooLong = response(); await handler({ user: { role: 'customer' }, body: { idea: 'x'.repeat(2001) } }, tooLong); assert.equal(tooLong.statusCode, 400);
    const ok = response(); await handler({ user: { id: 7, role: 'customer' }, body: { idea: ` ${IDEA} ` } }, ok);
    assert.equal(ok.statusCode, 200); assert.equal(received, IDEA); assert.equal(ok.body.data.description, IDEA); assert.equal(ok.headers['Cache-Control'], 'no-store');
});

test('disabled feature returns a structured Vietnamese message and never calls provider', async () => {
    let providerCalled = false;
    const analyzeIdea = createHandmadeIdeaAiService({ env: { HANDMADE_IDEA_AI_ENABLED: 'false' }, fetchImpl: async () => { providerCalled = true; } });
    const handler = createHandmadeIdeaAnalysisHandler({ analyzeIdea });
    const res = response();
    await handler({ user: { id: 7, role: 'customer' }, body: { idea: IDEA } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'AI_IDEA_DISABLED');
    assert.equal(res.body.message, 'Tính năng AI hiện chưa được bật.');
    assert.equal(providerCalled, false);
});

test('JWT middleware validates a signed test token and rejects missing/invalid tokens', () => {
    const previous = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'unit-test-secret-only';
    try {
        const token = jwt.sign({ id: 7, role: 'customer' }, process.env.JWT_SECRET);
        const req = { headers: { authorization: `Bearer ${token}` } }; const res = response(); let called = false;
        verifyToken(req, res, () => { called = true; }); assert.equal(called, true); assert.equal(req.user.id, 7);
        const missing = response(); verifyToken({ headers: {} }, missing, () => assert.fail('must reject')); assert.equal(missing.statusCode, 401);
        const invalid = response(); verifyToken({ headers: { authorization: 'Bearer invalid' } }, invalid, () => assert.fail('must reject')); assert.equal(invalid.statusCode, 401);
    } finally { if (previous === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previous; }
});

test('rate limit is per authenticated customer and returns retry-after after five analyses', () => {
    let now = 1000; const limit = createIdeaRateLimit({ now: () => now, limit: 5, windowMs: 60000 });
    for (let i = 0; i < 5; i++) { let next = false; limit({ user: { id: 7 } }, response(), () => { next = true; }); assert.equal(next, true); }
    const blocked = response(); limit({ user: { id: 7 } }, blocked, () => assert.fail('rate limit should reject'));
    assert.equal(blocked.statusCode, 429); assert.equal(blocked.headers['Retry-After'], '60');
    let otherNext = false; limit({ user: { id: 8 } }, response(), () => { otherNext = true; }); assert.equal(otherNext, true);
    now += 60001; let resetNext = false; limit({ user: { id: 7 } }, response(), () => { resetNext = true; }); assert.equal(resetNext, true);
});

test('customer guard rejects wrong role before handler', () => {
    const res = response(); let called = false; customerOnly({ user: { role: 'admin' } }, res, () => { called = true; });
    assert.equal(called, false); assert.equal(res.statusCode, 403);
});
