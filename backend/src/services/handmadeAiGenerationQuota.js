const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DAY_MS = 24 * 60 * 60 * 1000;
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
        for (const [userId, record] of Object.entries(current.users)) {
            const expiredSuccess = !record.successAt || timestamp >= record.successAt + DAY_MS;
            const expiredCooldown = !record.retryAfterAt || timestamp >= record.retryAfterAt;
            const expiredReservation = !record.inFlightUntil || timestamp >= record.inFlightUntil;
            if (expiredSuccess && expiredCooldown && expiredReservation) delete current.users[userId];
        }
    }

    function status(userId, timestamp = now()) {
        const current = readState();
        prune(current, timestamp);
        let changed = false;
        for (const record of Object.values(current.users)) {
            if (record.inFlightUntil && timestamp >= record.inFlightUntil) {
                const leaseEnd = record.inFlightUntil;
                record.inFlightUntil = 0;
                record.retryAfterAt = Math.max(record.retryAfterAt || 0, leaseEnd + cooldownMs);
                changed = true;
            }
        }
        const record = current.users[String(userId)];
        if (record?.successAt && timestamp < record.successAt + DAY_MS) {
            if (changed) persist();
            return { allowed: false, code: 'AI_GENERATION_LIMIT', retryAfterSeconds: Math.ceil((record.successAt + DAY_MS - timestamp) / 1000) };
        }
        const pending = Object.values(current.users).find((item) => item.inFlightUntil && timestamp < item.inFlightUntil);
        if (pending) {
            if (changed) persist();
            return { allowed: false, code: 'AI_GENERATION_BUSY', retryAfterSeconds: Math.ceil((pending.inFlightUntil - timestamp) / 1000) };
        }
        if (!record) {
            if (changed) persist();
            return { allowed: true };
        }
        if (record.retryAfterAt && timestamp < record.retryAfterAt) {
            if (changed) persist();
            return { allowed: false, code: 'AI_GENERATION_COOLDOWN', retryAfterSeconds: Math.ceil((record.retryAfterAt - timestamp) / 1000) };
        }
        if (changed) persist();
        return { allowed: true };
    }

    function reserve(userId, timestamp = now()) {
        const current = readState();
        const existing = status(userId, timestamp);
        if (!existing.allowed) return existing;
        current.users[String(userId)] = {
            inFlightUntil: timestamp + reservationMs,
            // If this process exits before recording the outcome, the lease is followed by a cooldown.
            retryAfterAt: timestamp + reservationMs + cooldownMs,
        };
        persist();
        return { allowed: true };
    }

    function finish(userId, succeeded, timestamp = now()) {
        const current = readState();
        if (succeeded) current.users[String(userId)] = { successAt: timestamp };
        else current.users[String(userId)] = { retryAfterAt: timestamp + cooldownMs };
        persist();
    }

    return { status, reserve, finish };
}

module.exports = { DAY_MS, FAILURE_COOLDOWN_MS, RESERVATION_MS, DEFAULT_STATE_FILE, createHandmadeAiGenerationQuota };
