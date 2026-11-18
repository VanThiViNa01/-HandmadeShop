const test = require('node:test');
const assert = require('node:assert/strict');
const createRecommendationRoutes = require('../src/routes/recommendationRoutes');
const { verifyToken } = require('../src/middleware/authMiddleware');

test('product view POST route is mounted with JWT verification', () => {
    const router = createRecommendationRoutes({ database: { execute: async () => [[]] } });
    const layer = router.stack.find((item) => item.route?.path === '/views/:productId');

    assert.ok(layer, 'view history route is registered');
    assert.equal(layer.route.methods.post, true);
    assert.equal(layer.route.stack[0].handle, verifyToken);
    assert.equal(layer.route.stack.length, 2);
});
