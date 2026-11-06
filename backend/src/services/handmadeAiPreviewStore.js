const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const uploadRoot = require('../config/uploadRoot');

const previewRoot = path.resolve(uploadRoot, 'ai-previews');
const entries = new Map();
const TTL_MS = 45 * 60 * 1000;

function isInside(parent, target) {
    return target.startsWith(`${parent}${path.sep}`);
}

async function removeEntry(id, entry) {
    entries.delete(id);
    await Promise.all(entry.options.map((option) => fs.unlink(option.filePath).catch(() => {})));
}

async function cleanupExpired(now = Date.now()) {
    for (const [id, entry] of entries) {
        if (now - entry.createdAt >= TTL_MS) await removeEntry(id, entry);
    }
    await fs.mkdir(previewRoot, { recursive: true });
    const names = await fs.readdir(previewRoot).catch(() => []);
    for (const name of names) {
        if (!/^ai-preview-[0-9a-f-]{36}-[0-2]\.(png|jpg|webp)$/.test(name)) continue;
        const filePath = path.join(previewRoot, name);
        const stat = await fs.stat(filePath).catch(() => null);
        if (stat?.isFile() && now - stat.mtimeMs >= TTL_MS) await fs.unlink(filePath).catch(() => {});
    }
}

async function savePreview(userId, items, now = Date.now()) {
    await cleanupExpired(now);
    if (!Array.isArray(items) || items.length < 1 || items.length > 3) throw new Error('Invalid AI preview count');
    const id = crypto.randomUUID();
    await fs.mkdir(previewRoot, { recursive: true });
    const saved = [];
    try {
        for (let index = 0; index < items.length; index += 1) {
            const item = items[index];
            if (!Buffer.isBuffer(item.buffer) || !['.png', '.jpg', '.webp'].includes(item.ext)) throw new Error('Invalid AI preview image');
            const filename = `ai-preview-${id}-${index}${item.ext}`;
            const filePath = path.join(previewRoot, filename);
            if (!isInside(previewRoot, filePath)) throw new Error('Unsafe AI preview path');
            await fs.writeFile(filePath, item.buffer, { flag: 'wx' });
            saved.push({ filePath, imageUrl: `/uploads/ai-previews/${filename}`, seed: item.seed, prompt: item.prompt });
        }
    } catch (error) {
        await Promise.all(saved.map((option) => fs.unlink(option.filePath).catch(() => {})));
        throw error;
    }
    entries.set(id, { ownerId: String(userId), createdAt: now, options: saved });
    return { id, options: saved.map(({ imageUrl, seed, prompt }, index) => ({ index, image_url: imageUrl, seed, prompt })) };
}

async function getOwnedOption(userId, id, index, now = Date.now()) {
    await cleanupExpired(now);
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id) || !Number.isInteger(index) || index < 0 || index > 2) return null;
    const entry = entries.get(id);
    if (!entry || entry.ownerId !== String(userId) || now - entry.createdAt >= TTL_MS) return null;
    const option = entry.options[index];
    if (!option) return null;
    const realRoot = await fs.realpath(previewRoot);
    const realFile = await fs.realpath(option.filePath).catch(() => null);
    if (!realFile || !isInside(realRoot, realFile)) return null;
    return { id, index, filePath: realFile, imageUrl: option.imageUrl };
}

async function claimOwnedOption(userId, id, index, now = Date.now()) {
    const option = await getOwnedOption(userId, id, index, now);
    if (!option) return null;
    const entry = entries.get(id);
    if (!entry || entry.claimed) return null;
    entry.claimed = true;
    return option;
}

function releasePreviewClaim(id) {
    const entry = entries.get(id);
    if (entry) entry.claimed = false;
}

async function consumePreview(id) {
    const entry = entries.get(id);
    if (entry) await removeEntry(id, entry);
}

const cleanupTimer = setInterval(() => { cleanupExpired().catch(() => {}); }, 15 * 60 * 1000);
cleanupTimer.unref?.();

module.exports = { previewRoot, TTL_MS, savePreview, getOwnedOption, claimOwnedOption, releasePreviewClaim, consumePreview, cleanupExpired };
