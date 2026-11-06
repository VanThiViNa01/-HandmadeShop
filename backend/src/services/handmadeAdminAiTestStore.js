const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateImageContent } = require('../utils/imageValidation');

const TTL_MS = 30 * 60 * 1000;
const storeRoot = path.resolve(__dirname, '../..', '.runtime', 'handmade-ai-admin-tests');
const savedStoreRoot = path.resolve(__dirname, '../..', '.runtime', 'handmade-ai-admin-test-saved');
const ID_PATTERN = /^[0-9a-f-]{36}$/i;
const EXTENSION_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

function safeImageName(testId, index, ext) {
    return `admin-ai-test-${testId}-${index}${ext}`;
}

function metadataName(testId) {
    return `admin-ai-test-${testId}.json`;
}

function validMetadata(value, expectedId) {
    if (!value || value.version !== 1 || !ID_PATTERN.test(String(value.testId || ''))
        || (expectedId && value.testId !== expectedId) || !ID_PATTERN.test(String(value.runId || ''))
        || typeof value.ownerAdminId !== 'string' || !value.ownerAdminId || value.ownerAdminId.length > 128
        || !Number.isFinite(Date.parse(value.createdAt)) || !Array.isArray(value.options)
        || (value.preserveExpiredFiles !== undefined && typeof value.preserveExpiredFiles !== 'boolean')
        || value.options.length < 1 || value.options.length > 3) return false;
    const indexes = new Set();
    const imageIds = new Set();
    for (const option of value.options) {
        if (!option || !ID_PATTERN.test(String(option.imageId || ''))
            || !Number.isInteger(option.index) || option.index < 0 || option.index > 2
            || indexes.has(option.index) || imageIds.has(option.imageId)
            || typeof option.fileName !== 'string'
            || !Object.hasOwn(EXTENSION_MIME, path.extname(option.fileName).toLowerCase())
            || option.fileName !== safeImageName(value.testId, option.index, path.extname(option.fileName).toLowerCase())) return false;
        indexes.add(option.index);
        imageIds.add(option.imageId);
    }
    return true;
}

function createHandmadeAdminAiTestStore({ root = storeRoot, savedRoot = savedStoreRoot, now = Date.now } = {}) {
    const rootPath = path.resolve(root);
    const savedRootPath = path.resolve(savedRoot);
    const saveQueues = new Map();
    const metadataPath = (testId) => path.join(rootPath, metadataName(testId));
    const savedMetadataPath = (savedId) => path.join(savedRootPath, `admin-ai-test-saved-${savedId}.json`);
    const savedImageName = (savedId, index, ext) => `admin-ai-test-saved-${savedId}-${index}${ext}`;

    function validSavedMetadata(value, expectedId) {
        if (!value || value.version !== 1 || !ID_PATTERN.test(String(value.savedId || ''))
            || (expectedId && value.savedId !== expectedId) || !ID_PATTERN.test(String(value.sourcePreviewId || ''))
            || !ID_PATTERN.test(String(value.runId || '')) || typeof value.ownerAdminId !== 'string'
            || !value.ownerAdminId || value.ownerAdminId.length > 128 || !Number.isFinite(Date.parse(value.createdAt))
            || !Array.isArray(value.options) || value.options.length < 1 || value.options.length > 3) return false;
        const indexes = new Set();
        const imageIds = new Set();
        for (const option of value.options) {
            const ext = path.extname(option?.fileName || '').toLowerCase();
            if (!option || !ID_PATTERN.test(String(option.imageId || '')) || !Number.isInteger(option.index)
                || option.index < 0 || option.index > 2 || indexes.has(option.index) || imageIds.has(option.imageId)
                || !Object.hasOwn(EXTENSION_MIME, ext) || option.fileName !== savedImageName(value.savedId, option.index, ext)
                || !/^[a-f0-9]{64}$/i.test(String(option.sha256 || ''))) return false;
            indexes.add(option.index);
            imageIds.add(option.imageId);
        }
        return true;
    }

    async function readSavedMetadata(savedId) {
        if (typeof savedId !== 'string' || !ID_PATTERN.test(savedId)) return null;
        try {
            const value = JSON.parse(await fs.readFile(savedMetadataPath(savedId), 'utf8'));
            return validSavedMetadata(value, savedId) ? value : null;
        } catch { return null; }
    }

    async function persistSavedMetadata(metadata) {
        if (!validSavedMetadata(metadata, metadata.savedId)) throw new Error('Invalid saved image metadata');
        await fs.mkdir(savedRootPath, { recursive: true });
        const destination = savedMetadataPath(metadata.savedId);
        let handle;
        try {
            handle = await fs.open(destination, 'wx', 0o600);
            await handle.writeFile(JSON.stringify(metadata), 'utf8');
            await handle.sync();
        } catch (error) {
            if (error.code !== 'EEXIST') {
                await fs.unlink(destination).catch(() => {});
                throw error;
            }
            const existing = await readSavedMetadata(metadata.savedId);
            if (!existing || existing.ownerAdminId !== metadata.ownerAdminId) throw error;
        } finally {
            await handle?.close().catch(() => {});
        }
    }

    async function readMetadata(testId) {
        if (typeof testId !== 'string' || !ID_PATTERN.test(testId)) return null;
        let data;
        try { data = JSON.parse(await fs.readFile(metadataPath(testId), 'utf8')); }
        catch { return null; }
        return validMetadata(data, testId) ? data : null;
    }

    async function persistMetadata(metadata) {
        if (!validMetadata(metadata, metadata.testId)) throw new Error('Invalid preview metadata');
        await fs.mkdir(rootPath, { recursive: true });
        const destination = metadataPath(metadata.testId);
        const encoded = JSON.stringify(metadata);
        let handle;
        try {
            // wx guarantees an existing preview index is never overwritten. Writing
            // directly also works on Windows filesystems where hard links are denied.
            handle = await fs.open(destination, 'wx', 0o600);
            await handle.writeFile(encoded, 'utf8');
            await handle.sync();
        } catch (error) {
            if (error.code !== 'EEXIST') {
                await fs.unlink(destination).catch(() => {});
                throw error;
            }
            const existing = await readMetadata(metadata.testId);
            if (!existing || existing.runId !== metadata.runId || existing.ownerAdminId !== metadata.ownerAdminId) throw error;
        } finally {
            await handle?.close().catch(() => {});
        }
    }

    async function removeMetadataAndFiles(metadata) {
        if (!validMetadata(metadata, metadata.testId)) return;
        await Promise.all(metadata.options.map((option) => fs.unlink(path.join(rootPath, option.fileName)).catch(() => {})));
        await fs.unlink(metadataPath(metadata.testId)).catch(() => {});
    }

    async function cleanup(timestamp = now()) {
        await fs.mkdir(rootPath, { recursive: true });
        const names = await fs.readdir(rootPath).catch(() => []);
        for (const name of names) {
            const match = /^admin-ai-test-([0-9a-f-]{36})\.json$/i.exec(name);
            if (!match) continue;
            const metadata = await readMetadata(match[1]);
            if (metadata && !metadata.preserveExpiredFiles && timestamp - Date.parse(metadata.createdAt) >= TTL_MS) await removeMetadataAndFiles(metadata);
        }
        const remaining = await fs.readdir(rootPath).catch(() => []);
        for (const name of remaining) {
            if (!/^admin-ai-test-[0-9a-f-]{36}-[0-2]\.(png|jpg|webp)$/i.test(name)) continue;
            const testId = name.match(/^admin-ai-test-([0-9a-f-]{36})-[0-2]\.(?:png|jpg|webp)$/i)?.[1];
            const metadata = testId ? await readMetadata(testId) : null;
            if (metadata?.preserveExpiredFiles) continue;
            const filePath = path.join(rootPath, name);
            const stat = await fs.stat(filePath).catch(() => null);
            if (stat?.isFile() && timestamp - stat.mtimeMs >= TTL_MS) await fs.unlink(filePath).catch(() => {});
        }
    }

    async function save(adminId, outputs, { runId = crypto.randomUUID(), now: createdAtMs = now() } = {}) {
        await cleanup(createdAtMs);
        const ownerAdminId = String(adminId ?? '');
        if (!ownerAdminId || ownerAdminId.length > 128 || !ID_PATTERN.test(String(runId))) throw new Error('Invalid preview owner or run ID');
        if (!Array.isArray(outputs) || outputs.length < 1 || outputs.length > 3) throw new Error('Invalid admin test output count');
        const testId = crypto.randomUUID();
        await fs.mkdir(rootPath, { recursive: true });
        const options = [];
        const metadata = {
            version: 1,
            runId: String(runId),
            testId,
            ownerAdminId,
            createdAt: new Date(createdAtMs).toISOString(),
            options,
        };
        try {
            for (let index = 0; index < outputs.length; index += 1) {
                const item = outputs[index];
                if (!Buffer.isBuffer(item.buffer) || !Object.hasOwn(EXTENSION_MIME, item.ext)) throw new Error('Invalid generated image');
                const optionIndex = Number.isInteger(item.index) ? item.index : index;
                if (optionIndex < 0 || optionIndex > 2 || options.some((option) => option.index === optionIndex)) throw new Error('Invalid generated image index');
                const fileName = safeImageName(testId, optionIndex, item.ext);
                const filePath = path.join(rootPath, fileName);
                await fs.writeFile(filePath, item.buffer, { flag: 'wx', mode: 0o600 });
                options.push({ imageId: crypto.randomUUID(), index: optionIndex, fileName });
            }
            await persistMetadata(metadata);
        } catch (error) {
            await Promise.all(options.map((option) => fs.unlink(path.join(rootPath, option.fileName)).catch(() => {})));
            throw error;
        }
        return previewResponse(metadata);
    }

    function previewResponse(metadata) {
        return {
            id: metadata.testId,
            runId: metadata.runId,
            expiresAt: new Date(Date.parse(metadata.createdAt) + TTL_MS).toISOString(),
            options: metadata.options.map((option) => ({
                index: option.index,
                image_url: `/admin/ai-image-tests/${metadata.testId}/images/${option.index}`,
            })),
        };
    }

    async function getOwnedImage(adminId, testId, index, timestamp = now()) {
        await cleanup(timestamp);
        if (!Number.isInteger(index) || index < 0 || index > 2) return null;
        const metadata = await readMetadata(testId);
        if (!metadata || metadata.ownerAdminId !== String(adminId) || timestamp - Date.parse(metadata.createdAt) >= TTL_MS) return null;
        const option = metadata.options.find((item) => item.index === index);
        if (!option) return null;
        const realRoot = await fs.realpath(rootPath).catch(() => null);
        const candidate = path.join(rootPath, option.fileName);
        const realFile = await fs.realpath(candidate).catch(() => null);
        if (!realRoot || !realFile || !realFile.startsWith(`${realRoot}${path.sep}`)) return null;
        const ext = path.extname(option.fileName).toLowerCase();
        const buffer = await fs.readFile(realFile).catch(() => null);
        if (!buffer || !validateImageContent(buffer, EXTENSION_MIME[ext], option.fileName)) return null;
        return { buffer, ext, imageId: option.imageId };
    }

    async function getOwnedPreview(adminId, testId, timestamp = now()) {
        await cleanup(timestamp);
        const metadata = await readMetadata(testId);
        if (!metadata || metadata.ownerAdminId !== String(adminId) || timestamp - Date.parse(metadata.createdAt) >= TTL_MS) return null;
        for (const option of metadata.options) {
            const image = await getOwnedImage(adminId, testId, option.index, timestamp);
            if (!image) return null;
        }
        return previewResponse(metadata);
    }

    function savedPreviewResponse(metadata) {
        return {
            id: metadata.savedId,
            sourcePreviewId: metadata.sourcePreviewId,
            createdAt: metadata.createdAt,
            options: metadata.options.map((option) => ({
                index: option.index,
                image_url: `/admin/ai-image-tests/saved/${metadata.savedId}/images/${option.index}`,
            })),
        };
    }

    async function savePermanently(adminId, testId, timestamp = now()) {
        const key = `${String(adminId)}:${String(testId)}`;
        const prior = saveQueues.get(key) || Promise.resolve();
        const task = prior.catch(() => {}).then(async () => {
            const ownerId = String(adminId ?? '');
            if (!ownerId || !ID_PATTERN.test(String(testId || ''))) return null;
            const existingEntries = await fs.readdir(savedRootPath).catch(() => []);
            for (const name of existingEntries) {
                const match = /^admin-ai-test-saved-([0-9a-f-]{36})\.json$/i.exec(name);
                if (!match) continue;
                const metadata = await readSavedMetadata(match[1]);
                if (metadata?.ownerAdminId === ownerId && metadata.sourcePreviewId === testId) return savedPreviewResponse(metadata);
            }
            const preview = await getOwnedPreview(ownerId, testId, timestamp);
            if (!preview) return null;
            const sourceMetadata = await readMetadata(testId);
            if (!sourceMetadata || sourceMetadata.ownerAdminId !== ownerId) return null;

            const savedId = crypto.randomUUID();
            const options = [];
            await fs.mkdir(savedRootPath, { recursive: true });
            try {
                for (const option of sourceMetadata.options) {
                    const source = await getOwnedImage(ownerId, testId, option.index, timestamp);
                    if (!source) throw new Error('Source preview unavailable');
                    const buffer = source.buffer;
                    const ext = source.ext;
                    if (!validateImageContent(buffer, EXTENSION_MIME[ext], `saved${ext}`)) throw new Error('Source preview is not a valid image');
                    const fileName = savedImageName(savedId, option.index, ext);
                    const destination = path.join(savedRootPath, fileName);
                    await fs.writeFile(destination, buffer, { flag: 'wx', mode: 0o600 });
                    options.push({ imageId: crypto.randomUUID(), index: option.index, fileName, sha256: crypto.createHash('sha256').update(buffer).digest('hex') });
                }
                const metadata = {
                    version: 1,
                    savedId,
                    sourcePreviewId: testId,
                    runId: sourceMetadata.runId,
                    ownerAdminId: ownerId,
                    createdAt: new Date(timestamp).toISOString(),
                    options,
                };
                await persistSavedMetadata(metadata);
                return savedPreviewResponse(metadata);
            } catch (error) {
                await Promise.all(options.map((option) => fs.unlink(path.join(savedRootPath, option.fileName)).catch(() => {})));
                throw error;
            }
        });
        saveQueues.set(key, task);
        try { return await task; }
        finally { if (saveQueues.get(key) === task) saveQueues.delete(key); }
    }

    async function listSaved(adminId) {
        const ownerId = String(adminId ?? '');
        const names = await fs.readdir(savedRootPath).catch(() => []);
        const results = [];
        for (const name of names) {
            const match = /^admin-ai-test-saved-([0-9a-f-]{36})\.json$/i.exec(name);
            if (!match) continue;
            const metadata = await readSavedMetadata(match[1]);
            if (metadata?.ownerAdminId !== ownerId) continue;
            const images = await Promise.all(metadata.options.map((option) => getOwnedSavedImage(ownerId, metadata.savedId, option.index)));
            if (images.every(Boolean)) results.push(savedPreviewResponse(metadata));
        }
        return results.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 12);
    }

    async function getOwnedSavedImage(adminId, savedId, index) {
        if (!Number.isInteger(index) || index < 0 || index > 2) return null;
        const metadata = await readSavedMetadata(savedId);
        if (!metadata || metadata.ownerAdminId !== String(adminId)) return null;
        const option = metadata.options.find((item) => item.index === index);
        if (!option) return null;
        const realRoot = await fs.realpath(savedRootPath).catch(() => null);
        const candidate = path.join(savedRootPath, option.fileName);
        const realFile = await fs.realpath(candidate).catch(() => null);
        if (!realRoot || !realFile || !realFile.startsWith(`${realRoot}${path.sep}`)) return null;
        const buffer = await fs.readFile(realFile).catch(() => null);
        if (!buffer || crypto.createHash('sha256').update(buffer).digest('hex') !== option.sha256
            || !validateImageContent(buffer, EXTENSION_MIME[path.extname(option.fileName).toLowerCase()], option.fileName)) return null;
        return { buffer, ext: path.extname(option.fileName).toLowerCase(), imageId: option.imageId };
    }

    async function restoreLegacyPreview(run, timestamp = now()) {
        if (!run || !ID_PATTERN.test(String(run.id || '')) || !ID_PATTERN.test(String(run.testId || ''))
            || typeof run.adminId !== 'string' || !run.adminId || run.adminId.length > 128
            || !['complete', 'partial'].includes(run.status)
            || !Number.isFinite(Date.parse(run.createdAt)) || !Number.isFinite(Date.parse(run.finishedAt))) return null;
        const createdAtMs = Date.parse(run.createdAt);
        const finishedAtMs = Date.parse(run.finishedAt);
        // Use the earlier ledger reservation time as the expiry anchor. This can shorten
        // the remaining TTL slightly, but can never extend the original preview lifetime.
        if (finishedAtMs < createdAtMs || timestamp < createdAtMs || timestamp - createdAtMs >= TTL_MS) return null;
        const existing = await readMetadata(run.testId);
        if (existing) {
            if (existing.runId !== run.id || existing.ownerAdminId !== run.adminId) return null;
            return getOwnedPreview(run.adminId, run.testId, timestamp);
        }

        const safePrefix = `admin-ai-test-${run.testId}-`;
        const names = await fs.readdir(rootPath).catch(() => []);
        const candidates = names.filter((name) => {
            if (!name.startsWith(safePrefix)) return false;
            const match = /^admin-ai-test-[0-9a-f-]{36}-([0-2])\.(png|jpg|webp)$/i.exec(name);
            return Boolean(match && name === safeImageName(run.testId, Number(match[1]), `.${match[2].toLowerCase()}`));
        });
        if ((run.status === 'complete' && candidates.length !== 3) || candidates.length < 1 || candidates.length > 3) return null;
        const options = [];
        for (const fileName of candidates) {
            const index = Number(fileName.match(/-([0-2])\.(?:png|jpg|webp)$/i)[1]);
            if (options.some((option) => option.index === index)) return null;
            const filePath = path.join(rootPath, fileName);
            const stat = await fs.stat(filePath).catch(() => null);
            const ext = path.extname(fileName).toLowerCase();
            if (!stat?.isFile() || stat.mtimeMs < createdAtMs - 1000 || stat.mtimeMs > finishedAtMs + 5000) return null;
            const realRoot = await fs.realpath(rootPath).catch(() => null);
            const realFile = await fs.realpath(filePath).catch(() => null);
            if (!realRoot || !realFile || !realFile.startsWith(`${realRoot}${path.sep}`)) return null;
            const buffer = await fs.readFile(realFile).catch(() => null);
            if (!buffer || !validateImageContent(buffer, EXTENSION_MIME[ext], fileName)) return null;
            options.push({ imageId: crypto.randomUUID(), index, fileName });
        }
        options.sort((a, b) => a.index - b.index);
        const metadata = {
            version: 1,
            runId: run.id,
            testId: run.testId,
            ownerAdminId: run.adminId,
            createdAt: new Date(createdAtMs).toISOString(),
            // Keep recovered source files intact after expiry per the recovery request;
            // the index remains private and the TTL still blocks every retrieval.
            preserveExpiredFiles: true,
            options,
        };
        try { await persistMetadata(metadata); }
        catch { return null; }
        return previewResponse(metadata);
    }

    return { cleanup, save, getOwnedImage, getOwnedPreview, restoreLegacyPreview, savePermanently, listSaved, getOwnedSavedImage };
}

const defaultStore = createHandmadeAdminAiTestStore();
const cleanupTimer = setInterval(() => { defaultStore.cleanup().catch(() => {}); }, 10 * 60 * 1000);
cleanupTimer.unref?.();

module.exports = {
    TTL_MS,
    storeRoot,
    savedStoreRoot,
    createHandmadeAdminAiTestStore,
    cleanup: defaultStore.cleanup,
    save: defaultStore.save,
    getOwnedImage: defaultStore.getOwnedImage,
    getOwnedPreview: defaultStore.getOwnedPreview,
    restoreLegacyPreview: defaultStore.restoreLegacyPreview,
    savePermanently: defaultStore.savePermanently,
    listSaved: defaultStore.listSaved,
    getOwnedSavedImage: defaultStore.getOwnedSavedImage,
};
