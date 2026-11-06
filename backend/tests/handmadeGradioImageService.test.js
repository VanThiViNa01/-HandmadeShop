const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandmadeGradioImageService } = require('../src/services/handmadeGradioImageService');
const { validateImageContent } = require('../src/utils/imageValidation');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const imageUrl = 'https://black-forest-labs-flux-3-image-klein.hf.space/gradio_api/file=preview.png';
const galleryType = 'list[dict(image: filepath, caption: str | None) | dict(video: filepath, caption: str | None)]';

function createHarness({ quotaAt = 0, includeGallery = true, fetchImpl, timeoutMs = 1000, eventsForCall } = {}) {
    const calls = [];
    const connections = [];
    let active = 0;
    let maxActive = 0;
    let submitted = 0;
    const parameters = [
        { parameter_name: 'prompt', component: 'Textbox', python_type: { type: 'str' } },
        ...(includeGallery ? [{ parameter_name: 'input_images', component: 'Gallery', python_type: { type: galleryType }, example_input: [{ image: { path: 'reference.png', meta: { _type: 'gradio.FileData' }, orig_name: 'reference.png' }, caption: null }] }] : []),
        { parameter_name: 'mode_choice', component: 'Radio', python_type: { type: 'str' } },
        { parameter_name: 'seed', component: 'Slider', python_type: { type: 'float' } },
        { parameter_name: 'randomize_seed', component: 'Checkbox', python_type: { type: 'bool' } },
        { parameter_name: 'width', component: 'Slider', python_type: { type: 'float' } },
        { parameter_name: 'height', component: 'Slider', python_type: { type: 'float' } },
        { parameter_name: 'num_inference_steps', component: 'Slider', python_type: { type: 'float' } },
        { parameter_name: 'guidance_scale', component: 'Slider', python_type: { type: 'float' } },
        { parameter_name: 'prompt_upsampling', component: 'Checkbox', python_type: { type: 'bool' } },
    ];
    const client = {
        async view_api() { return { named_endpoints: { '/generate': { parameters } } }; },
        submit(endpoint, payload) {
            submitted += 1;
            calls.push({ endpoint, payload });
            const thisCall = submitted;
            return {
                async *[Symbol.asyncIterator]() {
                    active += 1;
                    maxActive = Math.max(maxActive, active);
                    try {
                        const events = eventsForCall
                            ? eventsForCall(thisCall, payload)
                            : thisCall === quotaAt
                                ? [{ type: 'status', stage: 'error', message: 'ZeroGPU daily quota exceeded' }]
                                : [{ type: 'data', data: [{ url: imageUrl }, payload.seed, payload.prompt] }];
                        for (const event of events) yield event;
                    } finally { active -= 1; }
                },
                async cancel() {},
            };
        },
    };
    const service = createHandmadeGradioImageService({
        env: { HANDMADE_AI_ENABLED: 'true', HANDMADE_AI_PROVIDER: 'huggingface-gradio', HANDMADE_AI_QUOTA_APPROVED: 'true', HF_TOKEN: 'hf_test_only' },
        connect: async (...args) => { connections.push(args); return client; },
        fetchImpl: fetchImpl || (async () => new Response(png, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } })),
        timeoutMs,
    });
    return { service, calls, connections, get maxActive() { return maxActive; }, get submitted() { return submitted; } };
}

test('subscribes to both data and status events so Gradio job errors are not mistaken for empty successful completion', async () => {
    const harness = createHarness({ eventsForCall: () => [{
        type: 'status', stage: 'error', code: 'job_failed', message: 'Space job failed',
    }] });
    await assert.rejects(harness.service.generate({ prompt: 'Crochet bag' }), { code: 'AI_GRADIO_FAILED' });
    assert.deepEqual(harness.connections[0][1], { events: ['data', 'status'] });
});

async function captureServiceLogs(run) {
    const lines = [];
    const originalInfo = console.info;
    console.info = (line) => {
        try { lines.push(JSON.parse(line)); } catch { /* Only structured service logs are retained in this helper. */ }
    };
    try { await run(); }
    finally { console.info = originalInfo; }
    return lines;
}

test('sends the actual reference image bytes in the current Gallery image-FileData objects on all three sequential jobs', async () => {
    assert.equal(validateImageContent(png, 'image/png', 'fixture.png'), true);
    const harness = createHarness();
    const result = await harness.service.generate({
        prompt: 'Crochet bag design',
        count: 3,
        referenceFiles: [{ buffer: png, originalname: 'reference.png', mimetype: 'image/png' }],
    });
    assert.equal(result.items.length, 3);
    assert.equal(result.partial, false);
    assert.equal(harness.maxActive, 1);
    assert.deepEqual(harness.calls.map((call) => call.endpoint), ['/generate', '/generate', '/generate']);
    assert.equal(new Set(harness.calls.map((call) => call.payload.seed)).size, 3);
    assert.ok(harness.calls.every((call) => call.payload.randomize_seed === false && call.payload.width === 1024 && call.payload.height === 1024 && call.payload.prompt_upsampling === false));
    for (const call of harness.calls) {
        assert.equal(call.payload.input_images.length, 1);
        const galleryImage = call.payload.input_images[0];
        const file = galleryImage.image;
        assert.ok(file instanceof File);
        assert.equal(file.name, 'reference.png');
        assert.equal(galleryImage.caption, null);
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
    }
    assert.ok(result.items.every((item) => item.buffer.equals(png) && item.ext === '.png'));
});

test('a one-image request submits exactly one Gradio job and includes the reference bytes', async () => {
    const harness = createHarness();
    const result = await harness.service.generate({
        prompt: 'Change the handle color on this crochet bag',
        count: 1,
        referenceFiles: [{ buffer: png, originalname: 'test-reference.png', mimetype: 'image/png' }],
    });
    assert.equal(result.items.length, 1);
    assert.equal(harness.submitted, 1);
    assert.equal(harness.maxActive, 1);
    assert.equal(harness.calls[0].payload.input_images.length, 1);
    const galleryImage = harness.calls[0].payload.input_images[0];
    const file = galleryImage.image;
    assert.ok(file instanceof File);
    assert.equal(file.name, 'test-reference.png');
    assert.equal(galleryImage.caption, null);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
});

test('text-only requests send the Gallery parameter as an empty array', async () => {
    const harness = createHarness();
    await harness.service.generate({ prompt: 'A crochet bag', count: 1 });
    assert.deepEqual(harness.calls[0].payload.input_images, []);
});

test('logs safe output structure for data and status events without logging URLs, prompt, or response contents', async () => {
    const harness = createHarness({ eventsForCall: () => [
        { type: 'status', stage: 'pending', code: 'queue_pending' },
        { type: 'data', data: [{ url: 'https://black-forest-labs-flux-3-image-klein.hf.space/file=image.png?private=secret' }, 1234, 'private crochet prompt'], code: 'output_ready' },
        { type: 'status', stage: 'complete' },
    ] });
    const logs = await captureServiceLogs(() => harness.service.generate({ prompt: 'private crochet prompt', count: 1 }));
    const dataLog = logs.find((entry) => entry.phase === 'gradio-data-event');
    const statusLogs = logs.filter((entry) => entry.phase === 'gradio-status-event');
    const completeLog = logs.find((entry) => entry.phase === 'gradio-job-complete');
    assert.ok(dataLog.requestId);
    assert.equal(dataLog.dataEventCount, 1);
    assert.equal(dataLog.dataShape.type, 'array');
    assert.equal(dataLog.dataShape.elementCount, 3);
    assert.deepEqual(dataLog.dataShape.elements[0], { index: 0, type: 'object', fieldNames: ['url'], hasImageUrl: true });
    assert.equal(statusLogs.length, 2);
    assert.equal(completeLog.jobStatus, 'completed');
    assert.equal(completeLog.eventCount, 3);
    const serializedLogs = JSON.stringify(logs);
    assert.doesNotMatch(serializedLogs, /hf\.space|private|secret|private crochet prompt|base64/i);
});

test('distinguishes no data event, empty data, and malformed output structure in diagnostics', async () => {
    const cases = [
        { name: 'no data event', events: [], diagnosticCode: 'AI_NO_DATA_EVENT', eventCount: 0, dataEventCount: 0 },
        { name: 'empty data', events: [{ type: 'data', data: [] }], diagnosticCode: 'AI_OUTPUT_EMPTY', eventCount: 1, dataEventCount: 1 },
        { name: 'malformed output', events: [{ type: 'data', data: { image: null, path: '/tmp/private.png' } }], diagnosticCode: 'AI_OUTPUT_NOT_ARRAY', eventCount: 1, dataEventCount: 1 },
    ];
    for (const scenario of cases) {
        const harness = createHarness({ eventsForCall: () => scenario.events });
        let logs;
        await captureServiceLogs(async () => {
            await assert.rejects(harness.service.generate({ prompt: 'Do not log this prompt' }), { code: 'AI_INVALID_RESPONSE' });
        }).then((captured) => { logs = captured; });
        const invalid = logs.find((entry) => entry.phase === 'gradio-output-invalid');
        const complete = logs.find((entry) => entry.phase === 'gradio-job-complete');
        assert.equal(invalid.diagnosticCode, scenario.diagnosticCode, scenario.name);
        assert.equal(invalid.eventCount, scenario.eventCount, scenario.name);
        assert.equal(invalid.dataEventCount, scenario.dataEventCount, scenario.name);
        assert.ok(complete.requestId, scenario.name);
        assert.doesNotMatch(JSON.stringify(logs), /Do not log this prompt|private\.png/i);
    }
});

test('logs job failure and distinguishes Hugging Face quota exhaustion without raw error text', async () => {
    const harness = createHarness({ eventsForCall: () => [{
        type: 'status', stage: 'error', code: 'quota_exceeded', status: 503, message: 'ZeroGPU daily quota exceeded for private prompt',
    }] });
    let logs;
    await captureServiceLogs(async () => {
        await assert.rejects(harness.service.generate({ prompt: 'private prompt' }), { code: 'AI_QUOTA_EXHAUSTED' });
    }).then((captured) => { logs = captured; });
    const statusLog = logs.find((entry) => entry.phase === 'gradio-status-event');
    const failureLog = logs.find((entry) => entry.phase === 'gradio-job-failed');
    assert.equal(statusLog.jobStatus, 'quota_exhausted');
    assert.equal(statusLog.gradioStage, 'error');
    assert.equal(statusLog.gradioCode, 'quota_exceeded');
    assert.equal(statusLog.providerHttpStatus, 503);
    assert.ok(Number.isFinite(Date.parse(statusLog.timestamp)));
    assert.equal(statusLog.eventCount, 1);
    assert.equal(failureLog.code, 'AI_QUOTA_EXHAUSTED');
    assert.equal(failureLog.providerHttpStatus, 503);
    assert.equal(failureLog.errorCategory, 'zerogpu_quota');
    assert.equal(failureLog.diagnosticCode, 'GRADIO_ZERO_GPU_QUOTA');
    assert.doesNotMatch(JSON.stringify(logs), /ZeroGPU daily|private prompt/i);
});

test('logs a normal Gradio job failure separately from quota exhaustion', async () => {
    const harness = createHarness({ eventsForCall: () => [{
        type: 'status', stage: 'error', code: 'input_validation_error', message: 'Space rejected this request with private details',
    }] });
    let logs;
    await captureServiceLogs(async () => {
        await assert.rejects(harness.service.generate({ prompt: 'private request' }), { code: 'AI_INPUT_INVALID' });
    }).then((captured) => { logs = captured; });
    const failureLog = logs.find((entry) => entry.phase === 'gradio-status-event');
    assert.equal(failureLog.jobStatus, 'failed');
    assert.equal(failureLog.gradioStage, 'error');
    assert.equal(failureLog.gradioCode, 'input_validation_error');
    assert.equal(failureLog.errorCategory, 'input');
    assert.equal(failureLog.diagnosticCode, 'GRADIO_INPUT_INVALID');
    assert.equal(failureLog.code, 'AI_INPUT_INVALID');
    assert.equal(failureLog.eventCount, 1);
    assert.doesNotMatch(JSON.stringify(logs), /private details|private request/i);
});

test('distinguishes ZeroGPU quota, rate limit, access, input, unspecified quota, and unknown Gradio failures safely', async () => {
    const cases = [
        { name: 'explicit ZeroGPU quota', code: 'quota_exceeded', message: 'ZeroGPU daily quota exceeded for private prompt', expected: 'AI_QUOTA_EXHAUSTED', category: 'zerogpu_quota', diagnostic: 'GRADIO_ZERO_GPU_QUOTA' },
        { name: 'HTTP 429', code: 'http_429', status: 429, message: 'Too many requests for private prompt', expected: 'AI_RATE_LIMITED', category: 'rate_limit', diagnostic: 'GRADIO_HTTP_429' },
        { name: 'HTTP status code in event code', code: '429', message: 'Request rejected for private prompt', expected: 'AI_RATE_LIMITED', category: 'rate_limit', diagnostic: 'GRADIO_HTTP_429' },
        { name: 'rate limit code', code: 'rate_limit_exceeded', message: 'Request temporarily limited for private prompt', expected: 'AI_RATE_LIMITED', category: 'rate_limit', diagnostic: 'GRADIO_RATE_LIMIT' },
        { name: 'permission denied', code: 'permission_denied', message: 'Access denied for private prompt', expected: 'AI_ACCESS_DENIED', category: 'access', diagnostic: 'GRADIO_ACCESS_DENIED' },
        { name: 'invalid input', code: 'input_validation_error', message: 'Invalid value for private prompt', expected: 'AI_INPUT_INVALID', category: 'input', diagnostic: 'GRADIO_INPUT_INVALID' },
        { name: 'unspecified quota', code: 'quota_exceeded', message: 'Quota exceeded for private prompt', expected: 'AI_GRADIO_FAILED', category: 'unknown', diagnostic: 'GRADIO_QUOTA_UNSPECIFIED' },
        { name: 'unknown error', code: 'internal_failure', message: 'Sensitive internal detail for private prompt', expected: 'AI_GRADIO_FAILED', category: 'unknown', diagnostic: 'GRADIO_UNKNOWN_ERROR' },
    ];
    for (const scenario of cases) {
        const harness = createHarness({ eventsForCall: () => [{
            type: 'status', stage: 'error', code: scenario.code, status: scenario.status, message: scenario.message,
        }] });
        let logs;
        await captureServiceLogs(async () => {
            await assert.rejects(harness.service.generate({ prompt: 'private request' }), { code: scenario.expected }, scenario.name);
        }).then((captured) => { logs = captured; });
        const entry = logs.find((item) => item.phase === 'gradio-status-event');
        assert.ok(entry.requestId, scenario.name);
        assert.equal(entry.gradioCode, scenario.code, scenario.name);
        assert.equal(entry.gradioStage, 'error', scenario.name);
        assert.equal(entry.code, scenario.expected, scenario.name);
        assert.equal(entry.errorCategory, scenario.category, scenario.name);
        assert.equal(entry.diagnosticCode, scenario.diagnostic, scenario.name);
        assert.doesNotMatch(JSON.stringify(logs), /Sensitive internal detail|private prompt|private request|Access denied|ZeroGPU daily quota/i, scenario.name);
    }
});

test('keeps one or two finished images when ZeroGPU quota expires mid-batch', async () => {
    const harness = createHarness({ quotaAt: 3 });
    const result = await harness.service.generate({ prompt: 'Crochet flower', count: 3 });
    assert.equal(result.items.length, 2);
    assert.equal(result.partial, true);
    assert.equal(result.code, 'AI_QUOTA_EXHAUSTED');
    assert.equal(harness.submitted, 3);
    assert.equal(harness.maxActive, 1);
});

test('maps an aborted Hugging Face image download to the configured per-image timeout', async () => {
    const harness = createHarness({ timeoutMs: 20, fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }) });
    await assert.rejects(harness.service.generate({ prompt: 'Crochet bag' }), (error) => error.code === 'AI_IMAGE_DOWNLOAD_TIMEOUT' && error.status === 504 && /Tải ảnh từ Hugging Face/.test(error.message));
    assert.equal(harness.submitted, 1);
});

test('normalizes an AbortSignal timeout while reading the response body', async () => {
    const harness = createHarness({ timeoutMs: 20, fetchImpl: async (_url, { signal }) => new Response(new ReadableStream({
        start(controller) {
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
    }), { status: 200, headers: { 'content-type': 'image/png' } }) });
    await assert.rejects(harness.service.generate({ prompt: 'Crochet bag' }), (error) => error.code === 'AI_IMAGE_DOWNLOAD_TIMEOUT' && error.status === 504 && /Tải ảnh từ Hugging Face/.test(error.message));
});

test('cancels a Gradio job that remains queued beyond the configured per-image timeout', async () => {
    let cancelled = false;
    const queuedClient = {
        async view_api() { return { named_endpoints: { '/generate': { parameters: [{ parameter_name: 'prompt', component: 'Textbox' }] } } }; },
        submit() {
            let release;
            const waiting = new Promise((resolve) => { release = resolve; });
            return {
                async *[Symbol.asyncIterator]() { await waiting; },
                async cancel() { cancelled = true; release(); },
            };
        },
    };
    const queued = createHandmadeGradioImageService({
        env: { HANDMADE_AI_ENABLED: 'true', HANDMADE_AI_PROVIDER: 'huggingface-gradio', HANDMADE_AI_QUOTA_APPROVED: 'true', HF_TOKEN: 'hf_test_only' },
        connect: async () => queuedClient,
        timeoutMs: 20,
    });
    let logs;
    await captureServiceLogs(async () => {
        await assert.rejects(queued.generate({ prompt: 'Crochet bag' }), { code: 'AI_GRADIO_TIMEOUT', status: 504 });
    }).then((captured) => { logs = captured; });
    assert.equal(cancelled, true);
    const timeoutLog = logs.find((entry) => entry.phase === 'gradio-job-timeout');
    assert.equal(timeoutLog.jobStatus, 'timeout');
    assert.equal(timeoutLog.code, 'AI_GRADIO_TIMEOUT');
    assert.equal(timeoutLog.eventCount, 0);
});

test('keeps a saved first image when the second image download reaches its per-image deadline', async () => {
    let downloads = 0;
    const harness = createHarness({ timeoutMs: 40, fetchImpl: async (_url, { signal }) => {
        downloads += 1;
        if (downloads === 1) return new Response(png, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } });
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } });
    const result = await harness.service.generate({ prompt: 'Crochet flower', count: 3 });
    assert.equal(result.items.length, 1);
    assert.equal(result.partial, true);
    assert.equal(result.code, 'AI_IMAGE_DOWNLOAD_TIMEOUT');
    assert.equal(harness.submitted, 2);
});

test('does not send an uploaded reference when Space metadata does not confirm Gallery filepath input', async () => {
    const harness = createHarness({ includeGallery: false });
    await assert.rejects(harness.service.generate({ prompt: 'A crochet bag', referenceFiles: [{ buffer: png, originalname: 'reference.png', mimetype: 'image/png' }] }), { code: 'AI_REFERENCE_UNSUPPORTED' });
    assert.equal(harness.submitted, 0);
});

test('does not send reference bytes when current Space metadata no longer describes image FileData objects', async () => {
    let submitted = false;
    const incompatible = createHandmadeGradioImageService({
        env: { HANDMADE_AI_ENABLED: 'true', HANDMADE_AI_PROVIDER: 'huggingface-gradio', HANDMADE_AI_QUOTA_APPROVED: 'true', HF_TOKEN: 'hf_test_only' },
        connect: async () => ({
            async view_api() {
                return {
                    named_endpoints: {
                        '/generate': {
                            parameters: [
                                { parameter_name: 'prompt', component: 'Textbox' },
                                { parameter_name: 'input_images', component: 'Gallery', python_type: { type: 'list[str]' } },
                            ],
                        },
                    },
                };
            },
            submit() { submitted = true; throw new Error('must not submit an incompatible reference'); },
        }),
    });
    await assert.rejects(incompatible.generate({ prompt: 'Crochet bag', referenceFiles: [{ buffer: png, originalname: 'reference.png', mimetype: 'image/png' }] }), { code: 'AI_REFERENCE_UNSUPPORTED' });
    assert.equal(submitted, false);
});

test('rejects image URLs outside Hugging Face before downloading', async () => {
    const malicious = createHandmadeGradioImageService({
        env: { HANDMADE_AI_ENABLED: 'true', HANDMADE_AI_PROVIDER: 'huggingface-gradio', HANDMADE_AI_QUOTA_APPROVED: 'true', HF_TOKEN: 'hf_test_only' },
        connect: async () => ({
            async view_api() { return { named_endpoints: { '/generate': { parameters: [{ parameter_name: 'prompt', component: 'Textbox' }] } } }; },
            submit() { return { async *[Symbol.asyncIterator]() { yield { type: 'data', data: [{ url: 'https://example.com/image.png' }, 1, 'prompt'] }; }, async cancel() {} }; },
        }),
        fetchImpl: async () => { throw new Error('must not fetch'); },
    });
    await assert.rejects(malicious.generate({ prompt: 'A crochet bag' }), { code: 'AI_OUTPUT_URL_INVALID' });
});

test('normalizes connect and API-info timeouts separately from job and image-download timeouts', async () => {
    const env = { HANDMADE_AI_ENABLED: 'true', HANDMADE_AI_PROVIDER: 'huggingface-gradio', HANDMADE_AI_QUOTA_APPROVED: 'true', HF_TOKEN: 'hf_test_only' };
    const connectTimeout = createHandmadeGradioImageService({
        env,
        connect: async () => { throw Object.assign(new Error('request timed out'), { name: 'TimeoutError' }); },
        timeoutMs: 20,
    });
    await assert.rejects(connectTimeout.generate({ prompt: 'Crochet bag' }), (error) => error.code === 'AI_PROVIDER_TIMEOUT' && error.status === 504 && /Kết nối Hugging Face/.test(error.message));

    const apiInfoTimeout = createHandmadeGradioImageService({
        env,
        connect: async () => ({ async view_api() { throw new Error('Could not get API info. The operation was aborted due to timeout'); } }),
        timeoutMs: 20,
    });
    await assert.rejects(apiInfoTimeout.generate({ prompt: 'Crochet bag' }), (error) => error.code === 'AI_API_INFO_TIMEOUT' && error.status === 504 && /Đọc API Hugging Face/.test(error.message));
});

