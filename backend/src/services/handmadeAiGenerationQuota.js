const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SUCCESSFUL_GENERATIONS = 3;
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
// A 3-image batch is serial, with 90 seconds allowed per image plus startup/upload slack.
const RESERVATION_MS = 15 * 60 * 1000;
const DEFAULT_STATE_FILE = path.resolve(__dirname, '../..', '.runtime', 'handmade-ai-generation-state.json');

function createHandmadeAiGenerationQuota({
    filePath = DEFAULT_STATE_FILE,
    now = Date.now,
    cooldownMs = FAILURE_COOLDOWN_MS,
    reservationMs = RESERVATION_MS,
} = {}) {
    let state;

    function readState() {
        if (state) return state;
        try {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (parsed?.version !== 1 || !parsed.users || typeof parsed.users !== 'object' || Array.isArray(parsed.users)) throw new Error('Invalid handmade AI quota state');
            state = parsed;
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            state = { version: 1, users: {} };
        }
        return state;
    }

    function persist() {
        const current = readState();
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
        try {
            fs.writeFileSync(temporary, JSON.stringify(current), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
            fs.renameSync(temporary, filePath);
        } catch (error) {
            try { fs.unlinkSync(temporary); } catch { /* A failed write may not have created a temp file. */ }
            throw error;
        }
    }

    function prune(current, timestamp) {
        let changed = false;
        for (const [userId, record] of Object.entries(current.users)) {
            // Migrate the old single-success field in memory so existing quota state
            // remains valid and its still-active success continues to count.
            const storedSuccesses = Array.isArray(record.successTimestamps)
                ? record.successTimestamps
                : (Number.isFinite(record.successAt) ? [record.successAt] : []);
            const activeSuccesses = storedSuccesses.filter((successAt) => Number.isFinite(successAt) && timestamp < successAt + DAY_MS);
            if (!Array.isArray(record.successTimestamps) || record.successAt !== undefined || activeSuccesses.length !== storedSuccesses.length) changed = true;
            if (activeSuccesses.length) record.successTimestamps = activeSuccesses;
            else delete record.successTimestamps;
            delete record.successAt;
            const expiredSuccess = activeSuccesses.length === 0;
            const expiredCooldown = !record.retryAfterAt || timestamp >= record.retryAfterAt;
            const expiredReservation = !record.inFlightUntil || timestamp >= record.inFlightUntil;
            if (expiredSuccess && expiredCooldown && expiredReservation) {
                delete current.users[userId];
                changed = true;
            }
        }
        return changed;
    }

    function status(userId, timestamp = now()) {
        const current = readState();
        let changed = prune(current, timestamp);
        for (const record of Object.values(current.users)) {
            if (record.inFlightUntil && timestamp >= record.inFlightUntil) {
                const leaseEnd = record.inFlightUntil;
                record.inFlightUntil = 0;
                record.retryAfterAt = Math.max(record.retryAfterAt || 0, leaseEnd + cooldownMs);
                changed = true;
            }
        }
        const record = current.users[String(userId)];
        const successes = record?.successTimestamps || [];
        const remaining = Math.max(0, MAX_SUCCESSFUL_GENERATIONS - successes.length);
        if (successes.length >= MAX_SUCCESSFUL_GENERATIONS) {
            if (changed) persist();
            const nextAvailableAt = Math.min(...successes.map((successAt) => successAt + DAY_MS));
            return {
                allowed: false,
                code: 'AI_GENERATION_LIMIT',
                successCount: successes.length,
                remaining: 0,
                max: MAX_SUCCESSFUL_GENERATIONS,
                retryAfterSeconds: Math.ceil((nextAvailableAt - timestamp) / 1000),
            };
        }
        const pending = Object.values(current.users).find((item) => item.inFlightUntil && timestamp < item.inFlightUntil);
        if (pending) {
            if (changed) persist();
            return { allowed: false, code: 'AI_GENERATION_BUSY', successCount: successes.length, remaining, max: MAX_SUCCESSFUL_GENERATIONS, retryAfterSeconds: Math.ceil((pending.inFlightUntil - timestamp) / 1000) };
        }
        if (!record) {
            if (changed) persist();
            return { allowed: true, successCount: 0, remaining: MAX_SUCCESSFUL_GENERATIONS, max: MAX_SUCCESSFUL_GENERATIONS };
        }
        if (record.retryAfterAt && timestamp < record.retryAfterAt) {
            if (changed) persist();
            return { allowed: false, code: 'AI_GENERATION_COOLDOWN', successCount: successes.length, remaining, max: MAX_SUCCESSFUL_GENERATIONS, retryAfterSeconds: Math.ceil((record.retryAfterAt - timestamp) / 1000) };
        }
        if (changed) persist();
        return { allowed: true, successCount: successes.length, remaining, max: MAX_SUCCESSFUL_GENERATIONS };
    }

    function reserve(userId, timestamp = now()) {
        const current = readState();
        const existing = status(userId, timestamp);
        if (!existing.allowed) return existing;
        current.users[String(userId)] = {
            ...(current.users[String(userId)] || {}),
            inFlightUntil: timestamp + reservationMs,
            // If this process exits before recording the outcome, the lease is followed by a cooldown.
            retryAfterAt: timestamp + reservationMs + cooldownMs,
        };
        persist();
        return { allowed: true };
    }

    function finish(userId, succeeded, timestamp = now()) {
        const current = readState();
        const existing = current.users[String(userId)] || {};
        const successTimestamps = Array.isArray(existing.successTimestamps)
            ? existing.successTimestamps
            : (Number.isFinite(existing.successAt) ? [existing.successAt] : []);
        const activeSuccesses = successTimestamps.filter((successAt) => Number.isFinite(successAt) && timestamp < successAt + DAY_MS);
        current.users[String(userId)] = succeeded
            ? { successTimestamps: [...activeSuccesses, timestamp], inFlightUntil: 0, retryAfterAt: 0 }
            : { ...existing, successTimestamps: activeSuccesses, inFlightUntil: 0, retryAfterAt: timestamp + cooldownMs };
        persist();
    }

    return { status, reserve, finish };
}

module.exports = { DAY_MS, MAX_SUCCESSFUL_GENERATIONS, FAILURE_COOLDOWN_MS, RESERVATION_MS, DEFAULT_STATE_FILE, createHandmadeAiGenerationQuota };
