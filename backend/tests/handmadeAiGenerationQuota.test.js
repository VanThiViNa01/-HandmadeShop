const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DAY_MS, FAILURE_COOLDOWN_MS, MAX_SUCCESSFUL_GENERATIONS, createHandmadeAiGenerationQuota } = require('../src/services/handmadeAiGenerationQuota');

function withQuota(t, now = 1_000) {
    const directory = path.join(__dirname, `.tmp-ai-quota-${crypto.randomUUID()}`);
    fs.mkdirSync(directory, { recursive: true });
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const filePath = path.join(directory, 'quota.json');
    return { filePath, getNow: () => now, setNow: (value) => { now = value; }, create: () => createHandmadeAiGenerationQuota({ filePath, now: () => now }) };
}

test('allows three successful generations in a rolling 24-hour window and rejects the fourth', (t) => {
    const fixture = withQuota(t);
    const quota = fixture.create();

    assert.deepEqual(quota.status('customer-1').remaining, MAX_SUCCESSFUL_GENERATIONS);
    for (let turn = 0; turn < 3; turn += 1) {
        const reservation = quota.reserve('customer-1');
        assert.equal(reservation.allowed, true);
        quota.finish('customer-1', true, fixture.getNow());
        fixture.setNow(fixture.getNow() + 1_000);
    }

    const fourth = quota.status('customer-1');
    assert.equal(fourth.allowed, false);
    assert.equal(fourth.code, 'AI_GENERATION_LIMIT');
    assert.equal(fourth.successCount, 3);
    assert.equal(fourth.remaining, 0);
    assert.equal(fourth.retryAfterSeconds, Math.ceil((1_000 + DAY_MS - fixture.getNow()) / 1_000));
});

test('releases one slot when the oldest successful generation leaves the rolling window', (t) => {
    const fixture = withQuota(t);
    const quota = fixture.create();
    for (let turn = 0; turn < 3; turn += 1) {
        assert.equal(quota.reserve('customer-2').allowed, true);
        quota.finish('customer-2', true, fixture.getNow());
        fixture.setNow(fixture.getNow() + 1_000);
    }

    fixture.setNow(1_000 + DAY_MS + 1);
    const status = quota.status('customer-2');
    assert.equal(status.allowed, true);
    assert.equal(status.successCount, 2);
    assert.equal(status.remaining, 1);
});

test('failed generation keeps successful turns and applies only the existing cooldown', (t) => {
    const fixture = withQuota(t);
    const quota = fixture.create();
    assert.equal(quota.reserve('customer-3').allowed, true);
    quota.finish('customer-3', true, fixture.getNow());

    fixture.setNow(fixture.getNow() + 1_000);
    assert.equal(quota.reserve('customer-3').allowed, true);
    quota.finish('customer-3', false, fixture.getNow());
    const cooling = quota.status('customer-3');
    assert.equal(cooling.allowed, false);
    assert.equal(cooling.code, 'AI_GENERATION_COOLDOWN');
    assert.equal(cooling.successCount, 1);
    assert.equal(cooling.remaining, 2);

    fixture.setNow(fixture.getNow() + FAILURE_COOLDOWN_MS + 1);
    assert.equal(quota.status('customer-3').allowed, true);
    assert.equal(quota.status('customer-3').remaining, 2);
});

test('simultaneous reservations for one customer cannot pass the quota gate together', (t) => {
    const fixture = withQuota(t);
    const quota = fixture.create();
    const outcomes = Promise.all(Array.from({ length: 20 }, () => quota.reserve('customer-4')));
    return outcomes.then((results) => {
        assert.equal(results.filter((result) => result.allowed).length, 1);
        assert.ok(results.filter((result) => !result.allowed).every((result) => result.code === 'AI_GENERATION_BUSY'));
    });
});

test('reads existing version 1 quota files that stored one successful turn', (t) => {
    const fixture = withQuota(t);
    fs.writeFileSync(fixture.filePath, JSON.stringify({ version: 1, users: { 'customer-5': { successAt: 900 } } }));
    const status = fixture.create().status('customer-5', 1_000);
    assert.equal(status.allowed, true);
    assert.equal(status.successCount, 1);
    assert.equal(status.remaining, 2);
});

