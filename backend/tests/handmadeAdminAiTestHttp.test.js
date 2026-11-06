const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { verifyToken } = require('../src/middleware/authMiddleware');
const { requireAdmin } = require('../src/middleware/adminMiddleware');
const { createHandmadeAdminAiTestRoutes } = require('../src/routes/handmadeAdminAiTestRoutes');
const { createHandmadeAdminAiTestController } = require('../src/controllers/handmadeAdminAiTestController');
const { createHandmadeAdminAiTestStore, TTL_MS } = require('../src/services/handmadeAdminAiTestStore');

function jpegFixture(salt) {
    return Buffer.from([0xff,0xd8,0xff,0xc0,0x00,0x0b,0x08,0,16,0,16,1,1,0x11,0,0xff,0xda,0,8,1,1,0,0,63,0,salt,salt + 1,salt + 2,salt + 3,salt + 4,salt + 5,salt + 6,salt + 7,salt + 8,salt + 9,0xff,0xd9]);
}

function createApp({ store, env }) {
    const app = express();
    app.use(express.json());
    const controller = createHandmadeAdminAiTestController({
        env,
        service: { generate: async () => { throw new Error('Cloudflare must not be called by these tests'); } },
        store,
        ledger: { summary: async () => ({ usedToday: 1, dailyLimit: 10 }), latestPreviewForAdmin: async () => null },
    });
    app.use('/api/admin/ai-image-tests', createHandmadeAdminAiTestRoutes({ env, authenticate: verifyToken, authorizeAdmin: requireAdmin, upload: (_req, _res, next) => next(), controller }));
    return app;
}

test('HTTP flow authenticates image loads, avoids sendFile path races, saves exact bytes, survives restart, and keeps saved copies after temp expiry', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-http-'));
    const tempRoot = path.join(root, 'temporary');
    const savedRoot = path.join(root, 'saved');
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test-secret';
    t.after(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });

    let now = Date.UTC(2026, 10, 5, 12);
    const store = createHandmadeAdminAiTestStore({ root: tempRoot, savedRoot, now: () => now });
    const originals = [jpegFixture(10), jpegFixture(20), jpegFixture(30)];
    const preview = await store.save('admin-1', originals.map((buffer, index) => ({ index, buffer, ext: '.jpg' })), { runId: crypto.randomUUID(), now });
    const raceStore = Object.create(store);
    raceStore.getOwnedImage = async (...args) => {
        const found = await store.getOwnedImage(...args);
        if (found && args[2] === 0) {
            const metadata = JSON.parse(await fs.readFile(path.join(tempRoot, `admin-ai-test-${preview.id}.json`), 'utf8'));
            await fs.unlink(path.join(tempRoot, metadata.options[0].fileName));
        }
        return found;
    };
    const app = createApp({ store: raceStore, env: { HANDMADE_AI_ADMIN_TEST_ENABLED: 'true' } });
    const server = await new Promise((resolve, reject) => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
        instance.once('error', reject);
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/admin/ai-image-tests`;
    const admin1 = jwt.sign({ id: 'admin-1', role: 'admin' }, process.env.JWT_SECRET);
    const admin2 = jwt.sign({ id: 'admin-2', role: 'admin' }, process.env.JWT_SECRET);
    const customer = jwt.sign({ id: 'customer-1', role: 'customer' }, process.env.JWT_SECRET);

    // Simulate cleanup immediately after authorization/path validation. The response
    // must use the validated bytes already read by the store, not reopen a stale path.
    for (let index = 0; index < 3; index += 1) {
        const response = await fetch(`${baseUrl}/${preview.id}/images/${index}`, { headers: { Authorization: `Bearer ${admin1}` } });
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /image\/jpeg/);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), originals[index]);
        if (index === 0) {
            const metadata = JSON.parse(await fs.readFile(path.join(tempRoot, `admin-ai-test-${preview.id}.json`), 'utf8'));
            await fs.writeFile(path.join(tempRoot, metadata.options[0].fileName), originals[0], { flag: 'wx' });
        }
    }
    assert.equal((await fetch(`${baseUrl}/${preview.id}/images/0`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/${preview.id}/images/0`, { headers: { Authorization: `Bearer ${customer}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/${preview.id}/images/0`, { headers: { Authorization: `Bearer ${admin2}` } })).status, 404);

    const saveResponse = await fetch(`${baseUrl}/saved`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin1}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ previewId: preview.id }),
    });
    assert.equal(saveResponse.status, 200);
    const saved = (await saveResponse.json()).data;
    assert.equal(saved.options.length, 3);
    assert.match(saved.options[0].image_url, /^\/admin\/ai-image-tests\/saved\//);

    now += TTL_MS;
    const restartedStore = createHandmadeAdminAiTestStore({ root: tempRoot, savedRoot, now: () => now });
    const restartedApp = createApp({ store: restartedStore, env: { HANDMADE_AI_ADMIN_TEST_ENABLED: 'true' } });
    const restartedServer = await new Promise((resolve, reject) => {
        const instance = restartedApp.listen(0, '127.0.0.1', () => resolve(instance));
        instance.once('error', reject);
    });
    t.after(() => new Promise((resolve) => restartedServer.close(resolve)));
    const restartedBase = `http://127.0.0.1:${restartedServer.address().port}/api/admin/ai-image-tests`;
    assert.equal((await fetch(`${restartedBase}/${preview.id}/images/0`, { headers: { Authorization: `Bearer ${admin1}` } })).status, 404);
    const listResponse = await fetch(`${restartedBase}/saved`, { headers: { Authorization: `Bearer ${admin1}` } });
    assert.equal(listResponse.status, 200);
    const listed = (await listResponse.json()).data;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].options.length, 3);
    for (let index = 0; index < 3; index += 1) {
        const response = await fetch(`${restartedBase}/saved/${saved.id}/images/${index}`, { headers: { Authorization: `Bearer ${admin1}` } });
        assert.equal(response.status, 200);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), originals[index]);
    }
    assert.equal((await fetch(`${restartedBase}/saved/${saved.id}/images/0`, { headers: { Authorization: `Bearer ${admin2}` } })).status, 404);
    assert.equal((await fetch(`${restartedBase}/saved/${saved.id}/images/0`)).status, 401);
});
