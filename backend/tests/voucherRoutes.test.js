const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../src/routes/voucherRoutes');

test('voucher usage history route is an Admin-only GET endpoint', () => {
    const layer = router.stack.find((item) => item.route?.path === '/:id/usage');
    assert.ok(layer, 'usage history route is registered');
    assert.equal(layer.route.methods.get, true);
    assert.equal(layer.route.stack.length, 3, 'verifyToken, requireAdmin, then controller');
});
