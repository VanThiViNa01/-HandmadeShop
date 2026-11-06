const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { ESTIMATED_USD_PER_IMAGE, ESTIMATED_VND_PER_USD } = require('./handmadeCloudflareKleinTestService');

const DAILY_LIMIT = 10;
const LIFETIME_BUDGET_VND = 100000;
const DEFAULT_FILE = path.resolve(__dirname, '../..', '.runtime', 'handmade-ai-admin-test-ledger.json');

function createHandmadeAdminAiTestLedger({ filePath = DEFAULT_FILE, now = Date.now, lifetimeBudgetVnd = LIFETIME_BUDGET_VND, dailyLimit = DAILY_LIMIT } = {}) {
    let queue = Promise.resolve();
    const withLock = (callback) => {
        const next = queue.then(callback, callback);
        queue = next.catch(() => {});
        return next;
    };
    function read() {
        try {
            const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (state?.version !== 1 || !Array.isArray(state.runs)) throw new Error('Invalid admin AI test ledger');
            return state;
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            return { version: 1, runs: [] };
        }
    }
    async function persist(state) {
        await fsp.mkdir(path.dirname(filePath), { recursive: true });
        const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
        try {
            await fsp.writeFile(temporary, JSON.stringify(state), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
            try {
                await fsp.rename(temporary, filePath);
            } catch (error) {
                // Windows does not always replace an existing destination with rename().
                if (!['EPERM', 'EEXIST', 'EACCES'].includes(error.code)) throw error;
                await fsp.copyFile(temporary, filePath);
                await fsp.unlink(temporary);
            }
        } catch (error) {
            await fsp.unlink(temporary).catch(() => {});
            throw error;
        }
    }
    const dayKey = (stamp) => {
        const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(stamp);
        const date = Object.fromEntries(parts.map((part) => [part.type, part.value]));
        return `${date.year}-${date.month}-${date.day}`;
    };

    async function reserve(adminId, idempotencyKey) {
        return withLock(async () => {
            if (typeof idempotencyKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(idempotencyKey)) {
                return { allowed: false, code: 'AI_TEST_IDEMPOTENCY_REQUIRED' };
            }
            const state = read();
            const duplicate = state.runs.find((run) => run.idempotencyKey === idempotencyKey);
            if (duplicate) return { allowed: true, replay: true, run: duplicate };
            const stamp = now();
            const today = dayKey(stamp);
            const usedToday = state.runs.filter((run) => run.day === today).length;
            if (usedToday >= dailyLimit) return { allowed: false, code: 'AI_TEST_DAILY_LIMIT', usedToday, dailyLimit };
            const reservedUsd = Number((3 * ESTIMATED_USD_PER_IMAGE).toFixed(8));
            const reservedVnd = 3 * Math.ceil(ESTIMATED_USD_PER_IMAGE * ESTIMATED_VND_PER_USD);
            const spentVnd = state.runs.reduce((sum, run) => sum + Number(run.estimatedCostVnd || 0), 0);
            const reservedTotalVnd = state.runs.reduce((sum, run) => sum + Number(run.reservedCostVnd || 0), 0);
            if (spentVnd + reservedTotalVnd + reservedVnd > lifetimeBudgetVnd) return { allowed: false, code: 'AI_TEST_BUDGET_REACHED', budgetVnd: lifetimeBudgetVnd };
            const run = {
                id: crypto.randomUUID(), idempotencyKey, adminId: String(adminId), day: today,
                status: 'reserved', createdAt: new Date(stamp).toISOString(), attempts: 0,
                reservedCostVnd: reservedVnd, reservedCostUsd: reservedUsd,
                estimatedCostVnd: 0, estimatedCostUsd: 0,
            };
            state.runs.push(run);
            await persist(state);
            return { allowed: true, replay: false, run };
        });
    }

    async function finish(idempotencyKey, { status, attempts = 0, testId = null, errorCode = null } = {}) {
        return withLock(async () => {
            const state = read();
            const run = state.runs.find((item) => item.idempotencyKey === idempotencyKey);
            if (!run) throw new Error('Admin AI test reservation missing');
            if (run.status !== 'reserved') return run;
            const count = Math.max(0, Math.min(3, Number.isInteger(attempts) ? attempts : 0));
            const costUsd = Number((count * ESTIMATED_USD_PER_IMAGE).toFixed(8));
            run.status = status;
            run.attempts = count;
            run.estimatedCostUsd = costUsd;
            run.estimatedCostVnd = count * Math.ceil(ESTIMATED_USD_PER_IMAGE * ESTIMATED_VND_PER_USD);
            run.reservedCostUsd = 0;
            run.reservedCostVnd = 0;
            if (testId) run.testId = testId;
            if (errorCode && /^[A-Z0-9_]{1,64}$/.test(errorCode)) run.errorCode = errorCode;
            run.finishedAt = new Date(now()).toISOString();
            await persist(state);
            return run;
        });
    }

    async function summary() {
        return withLock(async () => {
            const state = read();
            const stamp = now();
            const today = dayKey(stamp);
            const todayRuns = state.runs.filter((run) => run.day === today);
            const spentVnd = state.runs.reduce((sum, run) => sum + Number(run.estimatedCostVnd || 0), 0);
            const reservedVnd = state.runs.reduce((sum, run) => sum + Number(run.reservedCostVnd || 0), 0);
            return {
                usedToday: todayRuns.length,
                dailyLimit,
                estimatedSpendVnd: spentVnd,
                reservedBudgetVnd: reservedVnd,
                lifetimeBudgetVnd,
                remainingBudgetVnd: Math.max(0, lifetimeBudgetVnd - spentVnd - reservedVnd),
            };
        });
    }

    async function find(idempotencyKey) {
        return withLock(async () => read().runs.find((run) => run.idempotencyKey === idempotencyKey) || null);
    }
    async function latestPreviewForAdmin(adminId) {
        return withLock(async () => {
            const state = read();
            const matches = state.runs.filter((run) => String(run.adminId) === String(adminId)
                && ['complete', 'partial'].includes(run.status) && typeof run.testId === 'string');
            matches.sort((a, b) => Date.parse(b.finishedAt || b.createdAt) - Date.parse(a.finishedAt || a.createdAt));
            return matches[0] || null;
        });
    }
    return { reserve, finish, summary, find, latestPreviewForAdmin };
}

module.exports = { DAILY_LIMIT, LIFETIME_BUDGET_VND, DEFAULT_FILE, createHandmadeAdminAiTestLedger };
