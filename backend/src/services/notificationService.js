const db = require('../config/database');

const cleanText = (value, max) => typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';

function safeInternalPath(value) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')
        || /[\u0000-\u0020\u007f]/.test(value) || value.length > 500) return null;
    try {
        const parsed = new URL(value, 'https://len-nha-minh.invalid');
        return parsed.origin === 'https://len-nha-minh.invalid' ? `${parsed.pathname}${parsed.search}${parsed.hash}` : null;
    } catch { return null; }
}

function createNotificationService({ pool = db } = {}) {
    async function insertForExecutor(executor, { userId, type, title, message, targetUrl, dedupeKey }) {
        if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) return false;
        const safeType = cleanText(type, 50);
        const safeTitle = cleanText(title, 160);
        const safeMessage = cleanText(message, 500);
        const safeUrl = safeInternalPath(targetUrl);
        const safeDedupeKey = cleanText(dedupeKey, 160);
        if (!safeType || !safeTitle || !safeMessage || !safeUrl || !safeDedupeKey) return false;
        await executor.execute(`INSERT INTO notifications
            (recipient_user_id, type, title, message, target_url, dedupe_key)
            VALUES (?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE id = id`, [Number(userId), safeType, safeTitle, safeMessage, safeUrl, safeDedupeKey]);
        return true;
    }

    async function createForUser(event) {
        try {
            return await insertForExecutor(pool, event);
        } catch (error) {
            // Notifications are best-effort for ordinary events.
            if (error.code !== 'ER_NO_SUCH_TABLE') console.warn('Notification write skipped:', error.code || 'DB_ERROR');
            return false;
        }
    }

    async function createForUserInTransaction(executor, event) {
        const saved = await insertForExecutor(executor, event);
        if (!saved) throw Object.assign(new Error('Notification data is invalid.'), { code: 'INVALID_USER_NOTIFICATION' });
        return true;
    }

    async function notifyAdmins(event) {
        try {
            const [admins] = await pool.execute("SELECT id FROM users WHERE role = 'admin' AND status = 'active'");
            if (!admins.length) return false;
            const results = await Promise.all(admins.map((admin) => insertForExecutor(pool, { ...event, userId: admin.id,
                dedupeKey: `${event.dedupeKey}:admin:${admin.id}` })));
            return results.every(Boolean);
        } catch (error) {
            if (error.code !== 'ER_NO_SUCH_TABLE') console.warn('Admin notification recipients unavailable:', error.code || 'DB_ERROR');
            return false;
        }
    }

    // Transactional variant used when a demo confirmation must commit with its audit + notification.
    async function notifyAdminsInTransaction(executor, event) {
        const [admins] = await executor.execute("SELECT id FROM users WHERE role = 'admin' AND status = 'active'");
        if (!admins.length) throw Object.assign(new Error('No active admin notification recipient.'), { code: 'NO_ACTIVE_ADMIN_RECIPIENT' });
        for (const admin of admins) {
            const saved = await insertForExecutor(executor, { ...event, userId: admin.id,
                dedupeKey: `${event.dedupeKey}:admin:${admin.id}` });
            if (!saved) throw Object.assign(new Error('Admin notification data is invalid.'), { code: 'INVALID_ADMIN_NOTIFICATION' });
        }
        return true;
    }

    return { createForUser, createForUserInTransaction, notifyAdmins, notifyAdminsInTransaction };
}

const service = createNotificationService();
module.exports = { safeInternalPath, createNotificationService, createForUser: service.createForUser,
    createForUserInTransaction: service.createForUserInTransaction,
    notifyAdmins: service.notifyAdmins, notifyAdminsInTransaction: service.notifyAdminsInTransaction };
