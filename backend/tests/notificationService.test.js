const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotificationService, safeInternalPath } = require('../src/services/notificationService');
const { createNotificationController } = require('../src/controllers/notificationController');

test('notification service rejects external targets and inserts only safe internal notifications', async () => {
    const calls = [];
    const service = createNotificationService({ pool: { execute: async (...args) => { calls.push(args); return [{ affectedRows: 1 }, []]; } } });
    assert.equal(safeInternalPath('https://example.com'), null);
    assert.equal(safeInternalPath('//example.com'), null);
    assert.equal(safeInternalPath('/\\example.com'), null);
    assert.equal(safeInternalPath('/orders/42?tab=payment'), '/orders/42?tab=payment');
    assert.equal(await service.createForUser({ userId: 3, type: 'order', title: 'Đơn mới', message: 'Đã cập nhật.', targetUrl: 'https://evil.test', dedupeKey: 'order:4' }), false);
    assert.equal(calls.length, 0);
    assert.equal(await service.createForUser({ userId: 3, type: 'order', title: 'Đơn mới', message: 'Đã cập nhật.', targetUrl: '/orders/4', dedupeKey: 'order:4:ready' }), true);
    assert.match(calls[0][0], /ON DUPLICATE KEY UPDATE/);
    assert.deepEqual(calls[0][1], [3, 'order', 'Đơn mới', 'Đã cập nhật.', '/orders/4', 'order:4:ready']);
});

test('admin notifications target only active admin recipients and use recipient-scoped dedupe keys', async () => {
    const calls = [];
    const pool = { execute: async (sql, values) => {
        calls.push({ sql, values });
        if (sql.includes('SELECT id FROM users')) return [[{ id: 7 }, { id: 9 }], []];
        return [{ affectedRows: 1 }, []];
    } };
    const service = createNotificationService({ pool });
    await service.notifyAdmins({ type: 'new_order', title: 'Đơn mới', message: 'Cần xử lý.', targetUrl: '/admin/orders', dedupeKey: 'order:42:new' });
    assert.match(calls[0].sql, /role = 'admin' AND status = 'active'/);
    assert.deepEqual(calls.slice(1).map((call) => call.values[0]), [7, 9]);
    assert.deepEqual(calls.slice(1).map((call) => call.values[5]), ['order:42:new:admin:7', 'order:42:new:admin:9']);
});

test('notification writes safely no-op before the reviewed migration exists', async () => {
    const service = createNotificationService({ pool: { execute: async () => { throw Object.assign(new Error('missing'), { code: 'ER_NO_SUCH_TABLE' }); } } });
    assert.equal(await service.createForUser({ userId: 2, type: 'order', title: 'Đơn', message: 'Tin.', targetUrl: '/orders/1', dedupeKey: 'order:1' }), false);
});

test('notification list and mark-read queries are always scoped to the authenticated recipient', async () => {
    const calls = [];
    const pool = { execute: async (sql, values) => {
        calls.push({ sql, values });
        if (sql.includes('SELECT id,type,title')) return [[{ id: 12, target_url: '//evil.test', is_read: 0 }], []];
        if (sql.includes('COUNT(*)')) return [[{ unread_count: 1 }], []];
        if (sql.startsWith('UPDATE')) return [{ affectedRows: 0 }, []];
        if (sql.includes('SELECT id,is_read')) return [[], []];
        return [[], []];
    } };
    const controller = createNotificationController({ pool });
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, set() { return this; }, json(body) { this.body = body; return this; } };
    await controller.list({ user: { id: 41 }, query: { limit: 100 } }, response);
    assert.equal(response.body.data.unread_count, 1);
    assert.equal(response.body.data.notifications[0].target_url, null);
    assert.deepEqual(calls[0].values, [41, 30], 'limit is capped and the user id is supplied by authentication');
    assert.deepEqual(calls[1].values, [41]);
    await controller.markRead({ user: { id: 41 }, params: { id: '12' } }, response);
    assert.equal(response.statusCode, 404, 'a notification owned by another user is indistinguishable from a missing id');
    assert.deepEqual(calls[2].values, ['12', 41]);
    assert.deepEqual(calls[3].values, ['12', 41]);
});

test('mark-all-read only updates notifications belonging to the authenticated account', async () => {
    let update;
    const controller = createNotificationController({ pool: { execute: async (sql, values) => { update = { sql, values }; return [{ affectedRows: 2 }, []]; } } });
    const response = { json(body) { this.body = body; return this; }, status(code) { this.statusCode = code; return this; } };
    await controller.markAllRead({ user: { id: 55 } }, response);
    assert.match(update.sql, /WHERE recipient_user_id=\? AND is_read=0/);
    assert.deepEqual(update.values, [55]);
    assert.equal(response.body.data.updated, 2);
});
