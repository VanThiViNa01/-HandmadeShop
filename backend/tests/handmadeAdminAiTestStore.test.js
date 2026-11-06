const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { TTL_MS, createHandmadeAdminAiTestStore } = require('../src/services/handmadeAdminAiTestStore');

function jpegFixture() {
    return Buffer.from([0xff,0xd8,0xff,0xc0,0x00,0x0b,0x08,0,16,0,16,1,1,0x11,0,0xff,0xda,0,8,1,1,0,0,63,0,1,2,3,4,5,6,7,8,9,10,0xff,0xd9]);
}

function legacyFileName(testId, index) {
    return `admin-ai-test-${testId}-${index}.jpg`;
}

test('preview index survives store recreation and remains private to its owning admin', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-preview-restart-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let now = Date.UTC(2026, 10, 5, 12);
    const ownerId = 'admin-owner';
    const saved = await createHandmadeAdminAiTestStore({ root, now: () => now }).save(ownerId,
        [0, 1, 2].map((index) => ({ index, buffer: jpegFixture(), ext: '.jpg' })),
        { runId: crypto.randomUUID(), now });

    const restartedStore = createHandmadeAdminAiTestStore({ root, now: () => now });
    const restored = await restartedStore.getOwnedPreview(ownerId, saved.id);
    assert.equal(restored.options.length, 3);
    assert.equal(restored.expiresAt, new Date(now + TTL_MS).toISOString());
    for (const option of restored.options) {
        const image = await restartedStore.getOwnedImage(ownerId, saved.id, option.index);
        assert.ok(image);
        assert.equal((await fs.readFile(image.filePath)).equals(jpegFixture()), true);
    }
    assert.equal(await restartedStore.getOwnedPreview('different-admin', saved.id), null);
    assert.equal(await restartedStore.getOwnedImage('different-admin', saved.id, 0), null);
});

test('expired preview is denied and cleaned without extending its original TTL', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-preview-expiry-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let now = Date.UTC(2026, 10, 5, 12);
    const store = createHandmadeAdminAiTestStore({ root, now: () => now });
    const saved = await store.save('admin-owner', [{ index: 0, buffer: jpegFixture(), ext: '.jpg' }], { runId: crypto.randomUUID(), now });
    now += TTL_MS;
    assert.equal(await createHandmadeAdminAiTestStore({ root, now: () => now }).getOwnedPreview('admin-owner', saved.id), null);
    assert.deepEqual(await fs.readdir(root), []);
});

test('legacy preview is restored only from a matching run and expires from the original ledger time', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-preview-legacy-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const createdAt = Date.UTC(2026, 10, 5, 12);
    const finishedAt = createdAt + 20_000;
    const testId = crypto.randomUUID();
    const run = {
        id: crypto.randomUUID(), testId, adminId: 'admin-owner', status: 'complete',
        createdAt: new Date(createdAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(),
    };
    const hashes = [];
    for (let index = 0; index < 3; index += 1) {
        const buffer = jpegFixture();
        const filePath = path.join(root, legacyFileName(testId, index));
        await fs.writeFile(filePath, buffer, { flag: 'wx' });
        await fs.utimes(filePath, finishedAt / 1000, finishedAt / 1000);
        hashes.push(crypto.createHash('sha256').update(buffer).digest('hex'));
    }

    const beforeExpiry = createdAt + TTL_MS - 1;
    const firstStore = createHandmadeAdminAiTestStore({ root, now: () => beforeExpiry });
    const preview = await firstStore.restoreLegacyPreview(run);
    assert.equal(preview.options.length, 3);
    assert.equal(Date.parse(preview.expiresAt), createdAt + TTL_MS);
    assert.equal(await firstStore.getOwnedPreview('different-admin', testId), null);

    const afterRestart = createHandmadeAdminAiTestStore({ root, now: () => beforeExpiry });
    assert.equal((await afterRestart.getOwnedPreview(run.adminId, testId)).options.length, 3);
    const afterHashes = await Promise.all([0, 1, 2].map(async (index) => {
        const image = await afterRestart.getOwnedImage(run.adminId, testId, index);
        return crypto.createHash('sha256').update(await fs.readFile(image.filePath)).digest('hex');
    }));
    assert.deepEqual(afterHashes, hashes);

    const atOriginalExpiry = createHandmadeAdminAiTestStore({ root, now: () => createdAt + TTL_MS });
    assert.equal(await atOriginalExpiry.getOwnedPreview(run.adminId, testId), null);
    assert.equal((await fs.readdir(root)).filter((name) => name.endsWith('.jpg')).length, 3);
    assert.equal(await fs.access(path.join(root, `admin-ai-test-${testId}.json`)).then(() => true, () => false), true);
});

test('legacy files without matching owner/run evidence are not indexed', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-preview-unowned-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const createdAt = Date.UTC(2026, 10, 5, 12);
    const testId = crypto.randomUUID();
    const run = {
        id: crypto.randomUUID(), testId, adminId: 'admin-owner', status: 'complete',
        createdAt: new Date(createdAt).toISOString(), finishedAt: new Date(createdAt + 1_000).toISOString(),
    };
    const filePath = path.join(root, legacyFileName(crypto.randomUUID(), 0));
    await fs.writeFile(filePath, jpegFixture());
    await fs.utimes(filePath, (createdAt + 500) / 1000, (createdAt + 500) / 1000);
    const store = createHandmadeAdminAiTestStore({ root, now: () => createdAt + 2_000 });
    assert.equal(await store.restoreLegacyPreview(run), null);
    assert.equal((await fs.readdir(root)).length, 1);
});
