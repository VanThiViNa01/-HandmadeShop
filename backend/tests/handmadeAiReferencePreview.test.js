const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReferencePromptDescription, createHandmadeAiPreviewController } = require('../src/controllers/handmadeAiPreviewController');
const { buildVariantPrompts } = require('../src/services/handmadeCloudflareKleinTestService');

function jpegFixture(width = 16, height = 16) {
    return Buffer.from([0xff,0xd8, 0xff,0xc0, 0x00,0x0b, 0x08, (height >> 8)&255,height&255, (width >> 8)&255,width&255, 1, 1,0x11,0,
        0xff,0xda, 0x00,0x08, 1,1,0,0,63,0, 1,2,3,4,5,6,7,8,9,10, 0xff,0xd9]);
}

function response() {
    return { statusCode: 200, headers: {}, status(code) { this.statusCode = code; return this; }, set(name, value) { this.headers[name] = value; return this; }, json(body) { this.body = body; return this; } };
}

const request = (file) => ({
    user: { id: 14, role: 'customer' },
    body: { description: 'Thỏ len màu trắng kem mặc váy xanh nhạt', product_type: 'Thú len', color: 'trắng kem', size: '20 cm' },
    ...(file ? { file } : {}),
    finishAiGeneration(value) {
        if (this.finished === undefined) this.finished = value;
    },
    releaseAiGenerationLock() {
        this.released = true;
        this.finishAiGeneration(false);
    },
});

test('reference prompt keeps product, color and size within the FLUX.2 input bound', () => {
    const prompt = buildReferencePromptDescription({ description: 'x'.repeat(2000), productType: 'Thú len', color: 'trắng kem', size: '20 cm' });
    assert.ok(prompt.length <= 700);
    assert.match(prompt, /Mandatory product type: Thú len/);
    assert.match(prompt, /Mandatory overall color preference: trắng kem/);
    assert.match(prompt, /Mandatory size: 20 cm/);
    assert.match(prompt, /Exact customer description in Vietnamese \(authoritative\)/);
});

test('uses mocked FLUX.2 with the uploaded reference and stores up to three preview outputs', async () => {
    let referenceCall;
    let savedItems;
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate() { assert.fail('text-only model must not run when a reference is present'); } },
        referenceImageService: { async generate(input) {
            referenceCall = input;
            return { outputs: [0, 1, 2].map(index => ({ index, buffer: Buffer.from([index + 1]), ext: '.png' })), partial: false };
        } },
        store: { async savePreview(userId, items) {
            assert.equal(userId, 14);
            savedItems = items;
            return { id: 'b814f6bb-a6b6-4663-914a-3a60e9ad45dd', options: items.map((item, index) => ({ index, image_url: `/uploads/ai-previews/${index}.png` })) };
        } },
    });
    const req = request({ buffer: jpegFixture(), mimetype: 'image/jpeg', originalname: 'ai-reference.jpg' });
    req.aiGenerationRequestId = 'a2c090d6-90ac-498d-a0a7-3892fe5801f9';
    const res = response();
    await handler(req, res);
    assert.equal(res.statusCode, 201);
    assert.equal(referenceCall.referenceImage, req.file);
    assert.match(referenceCall.description, /Mandatory product type: Thú len/);
    assert.match(referenceCall.description, /Exact customer description in Vietnamese/);
    assert.equal(savedItems.length, 3);
    assert.equal(res.body.data.options.length, 3);
    assert.equal(req.finished, true);
});

test('no-reference requests keep the existing FLUX.1 text-only path', async () => {
    let prompt;
    let referenceCalls = 0;
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate(input) { prompt = input.prompt; return { items: [{ buffer: Buffer.from([1]), ext: '.png' }] }; } },
        referenceImageService: { async generate() { referenceCalls += 1; throw new Error('must not use FLUX.2'); } },
        store: { async savePreview() { return { id: 'preview', options: [{ index: 0, image_url: '/preview.png' }] }; } },
    });
    const req = request(null);
    await handler(req, response());
    assert.match(prompt, /Faithful product photo/);
    assert.equal(referenceCalls, 0);
    assert.equal(req.finished, true);
});

test('rejects invalid reference dimensions before calling either provider and releases quota as a failure', async () => {
    let providerCalls = 0;
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate() { providerCalls += 1; } },
        referenceImageService: { async generate() { providerCalls += 1; } },
        store: { async savePreview() { assert.fail('invalid input cannot be saved'); } },
    });
    const req = request({ buffer: jpegFixture(512, 300), mimetype: 'image/jpeg', originalname: 'large.jpg' });
    const res = response();
    await handler(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'AI_REFERENCE_RESIZE_REQUIRED');
    assert.equal(providerCalls, 0);
    assert.equal(req.finished, false);
});

test('does not fall back to FLUX.1 when reference FLUX.2 fails with a quota error', async () => {
    let textCalls = 0;
    let saved = false;
    const handler = createHandmadeAiPreviewController({
        imageService: { async generate() { textCalls += 1; } },
        referenceImageService: { async generate() { throw Object.assign(new Error('Provider limit'), { code: 'AI_PROVIDER_LIMIT', status: 429 }); } },
        store: { async savePreview() { saved = true; } },
    });
    const req = request({ buffer: jpegFixture(), mimetype: 'image/jpeg', originalname: 'reference.jpg' });
    const res = response();
    await handler(req, res);
    assert.equal(res.statusCode, 429);
    assert.equal(res.body.code, 'AI_PROVIDER_LIMIT');
    assert.equal(textCalls, 0);
    assert.equal(saved, false);
    assert.equal(req.finished, false);
});

test('keeps per-part crab colors and counts mandatory while making all three reference variants distinct', () => {
    const requestText = 'Chú cua len thân đỏ, càng đỏ, hai cuống mắt trắng với đồng tử đen, yếm xanh dương nhạt và các chi tiết màu vàng.';
    const prompts = buildVariantPrompts(`${requestText} Mandatory product type: Thú len. Mandatory overall color preference: thân đỏ, càng đỏ, cuống mắt trắng, đồng tử đen, yếm xanh dương nhạt, chi tiết vàng.`);
    assert.equal(prompts.length, 3);
    for (const { prompt } of prompts) {
        assert.match(prompt, /All written customer requirements are mandatory and are the source of truth/);
        assert.match(prompt, /If image and text differ, follow the text/);
        assert.match(prompt, /body red, claws red, two eye stalks white with pupils black, pinafore pale blue/);
        assert.match(prompt, /yellow details/);
        assert.match(prompt, /thân đỏ, càng đỏ, hai cuống mắt trắng với đồng tử đen/);
    }
    assert.equal(new Set(prompts.map(({ prompt }) => prompt)).size, 3);
    assert.ok(prompts[0].prompt.includes('Option 1 — closest match'));
    assert.ok(prompts[1].prompt.includes('Option 2 — gentle variation'));
    assert.ok(prompts[2].prompt.includes('Option 3 — creative presentation'));
});
