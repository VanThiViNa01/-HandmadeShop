const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createRequire, Module } = require('node:module');

const backendRequire = createRequire(path.join(__dirname, '../src/services/handmadeAiPreviewStore.js'));

test('AI preview can only be claimed by its owner', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-preview-owner-'));
    const uploadRootPath = backendRequire.resolve('../config/uploadRoot');
    const storePath = backendRequire.resolve('../services/handmadeAiPreviewStore');
    const priorUploadRoot = Module._cache[uploadRootPath];
    const priorStore = Module._cache[storePath];
    const uploadRootModule = new Module(uploadRootPath);
    uploadRootModule.filename = uploadRootPath;
    uploadRootModule.loaded = true;
    uploadRootModule.exports = root;
    Module._cache[uploadRootPath] = uploadRootModule;
    delete Module._cache[storePath];

    try {
        const store = backendRequire(storePath);
        const preview = await store.savePreview(14, [{ buffer: Buffer.from('fixture image'), ext: '.png' }]);
        assert.equal(await store.claimOwnedOption(15, preview.id, 0), null);
        assert.ok(await store.claimOwnedOption(14, preview.id, 0));
        await store.consumePreview(preview.id);
    } finally {
        if (priorStore) Module._cache[storePath] = priorStore;
        else delete Module._cache[storePath];
        if (priorUploadRoot) Module._cache[uploadRootPath] = priorUploadRoot;
        else delete Module._cache[uploadRootPath];
        await fs.rm(root, { recursive: true, force: true });
    }
});
