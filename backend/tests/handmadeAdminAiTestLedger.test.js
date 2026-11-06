const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHandmadeAdminAiTestLedger } = require('../src/services/handmadeAdminAiTestLedger');

test('ledger serializes duplicate keys, enforces ten daily attempts and lifetime budget, and records estimated cost', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-ledger-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    let now = Date.UTC(2026, 10, 5, 12);
    const ledger = createHandmadeAdminAiTestLedger({ filePath: path.join(directory, 'ledger.json'), now: () => now, lifetimeBudgetVnd: 100000, dailyLimit: 10 });
    const duplicateKey = 'f39865b2-8e70-4a72-93b5-1f6ebd5afbe1';
    const duplicateReservations = await Promise.all([ledger.reserve(8, duplicateKey), ledger.reserve(8, duplicateKey)]);
    assert.equal(duplicateReservations.filter((item) => !item.replay).length, 1);
    assert.equal(duplicateReservations.filter((item) => item.replay).length, 1);
    await ledger.finish(duplicateKey, { status: 'complete', attempts: 3, testId: 'preview-1' });
    const attempts = await Promise.all(Array.from({ length: 9 }, (_, index) => ledger.reserve(8, `11111111-1111-4111-8111-${String(index + 1).padStart(12, '0')}`)));
    assert.equal(attempts.filter((item) => item.allowed && !item.replay).length, 9);
    const capped = await ledger.reserve(8, '22222222-2222-4222-8222-222222222222');
    assert.equal(capped.allowed, false);
    assert.equal(capped.code, 'AI_TEST_DAILY_LIMIT');
    const usage = await ledger.summary();
    assert.equal(usage.usedToday, 10);
    assert.equal(usage.dailyLimit, 10);
    assert.equal(usage.estimatedSpendVnd, 111);
    assert.equal(usage.remainingBudgetVnd, 98890);
    now += 24 * 60 * 60 * 1000;
    const nextDay = await ledger.reserve(8, '33333333-3333-4333-8333-333333333333');
    assert.equal(nextDay.allowed, true);
});

test('corrupt or unreadable state fails closed instead of resetting quota', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-ledger-corrupt-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const filePath = path.join(directory, 'ledger.json');
    await fs.writeFile(filePath, '{broken', 'utf8');
    const ledger = createHandmadeAdminAiTestLedger({ filePath });
    await assert.rejects(ledger.reserve(1, 'f39865b2-8e70-4a72-93b5-1f6ebd5afbe1'));
});

test('latest completed preview lookup is restricted to the requested admin', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-ledger-latest-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const filePath = path.join(directory, 'ledger.json');
    await fs.writeFile(filePath, JSON.stringify({ version: 1, runs: [
        { adminId: 'admin-a', status: 'complete', testId: 'old-preview', createdAt: '2026-11-05T10:00:00.000Z', finishedAt: '2026-11-05T10:01:00.000Z' },
        { adminId: 'admin-b', status: 'complete', testId: 'other-admin-preview', createdAt: '2026-11-05T10:02:00.000Z', finishedAt: '2026-11-05T10:03:00.000Z' },
        { adminId: 'admin-a', status: 'partial', testId: 'latest-preview', createdAt: '2026-11-05T10:04:00.000Z', finishedAt: '2026-11-05T10:05:00.000Z' },
        { adminId: 'admin-a', status: 'failed', testId: 'failed-preview', createdAt: '2026-11-05T10:06:00.000Z', finishedAt: '2026-11-05T10:07:00.000Z' },
    ] }), 'utf8');
    const ledger = createHandmadeAdminAiTestLedger({ filePath });
    assert.equal((await ledger.latestPreviewForAdmin('admin-a')).testId, 'latest-preview');
    assert.equal((await ledger.latestPreviewForAdmin('admin-b')).testId, 'other-admin-preview');
    assert.equal(await ledger.latestPreviewForAdmin('unknown'), null);
});
