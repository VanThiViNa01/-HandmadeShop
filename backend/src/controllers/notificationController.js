const db = require('../config/database');
const { safeInternalPath } = require('../services/notificationService');

const validId = (value) => /^[1-9]\d{0,18}$/.test(String(value ?? ''));
const unavailable = (res) => res.status(503).json({ success: false, code: 'NOTIFICATIONS_UNAVAILABLE', message: 'Thông báo đang tạm thời chưa khả dụng.' });

function createNotificationController({ pool = db } = {}) {
    return {
        list: async (req, res) => {
            const userId = Number(req.user?.id);
            if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập.' });
            const requested = Number(req.query?.limit || 10);
            const limit = Number.isInteger(requested) ? Math.max(1, Math.min(requested, 30)) : 10;
            try {
                const [rows] = await pool.execute(`SELECT id,type,title,message,target_url,is_read,created_at
                    FROM notifications WHERE recipient_user_id=? ORDER BY created_at DESC,id DESC LIMIT ?`, [userId, limit]);
                const [[count]] = await pool.execute('SELECT COUNT(*) AS unread_count FROM notifications WHERE recipient_user_id=? AND is_read=0', [userId]);
                return res.set('Cache-Control', 'no-store').json({ success: true, data: {
                    available: true, notifications: rows.map((row) => ({ ...row, target_url: safeInternalPath(row.target_url) })),
                    unread_count: Number(count.unread_count || 0),
                } });
            } catch (error) {
                if (error.code === 'ER_NO_SUCH_TABLE') return res.set('Cache-Control', 'no-store').json({ success: true, data: { available: false, notifications: [], unread_count: 0 } });
                return unavailable(res);
            }
        },
        markRead: async (req, res) => {
            if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Thông báo không hợp lệ.' });
            try {
                const [result] = await pool.execute(`UPDATE notifications SET is_read=1,read_at=COALESCE(read_at,NOW())
                    WHERE id=? AND recipient_user_id=? AND is_read=0`, [req.params.id, req.user.id]);
                if (!result.affectedRows) {
                    const [owned] = await pool.execute('SELECT id,is_read FROM notifications WHERE id=? AND recipient_user_id=? LIMIT 1', [req.params.id, req.user.id]);
                    if (!owned.length) return res.status(404).json({ success: false, message: 'Không tìm thấy thông báo.' });
                    return res.json({ success: true, data: { id: req.params.id, is_read: true } });
                }
                return res.json({ success: true, data: { id: req.params.id, is_read: true } });
            } catch { return unavailable(res); }
        },
        markAllRead: async (req, res) => {
            try {
                const [result] = await pool.execute(`UPDATE notifications SET is_read=1,read_at=COALESCE(read_at,NOW())
                    WHERE recipient_user_id=? AND is_read=0`, [req.user.id]);
                return res.json({ success: true, data: { updated: result.affectedRows } });
            } catch { return unavailable(res); }
        },
    };
}

const controller = createNotificationController();
module.exports = { createNotificationController, ...controller };
