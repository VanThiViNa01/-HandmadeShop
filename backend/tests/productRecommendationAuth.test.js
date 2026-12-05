const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createRecommendationController } = require('../src/controllers/recommendationController');

const withJwtSecret = async (run) => {
    const oldSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'recommendation-auth-test-secret';
    try { await run(); }
    finally {
        if (oldSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = oldSecret;
    }
};

const responseRecorder = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
});

test('recommendation behavior query uses only the user id in a verified JWT', async () => {
    await withJwtSecret(async () => {
        const calls = [];
        const database = { async execute(sql, params = []) {
            calls.push({ sql, params });
            if (sql.includes('activity.signal_strength')) return [Number(params[0]) === 17 ? [{ id: 1, category_id: 1, category_name: 'Thú bông', signal_strength: 5, behavior_type: 'favorite', event_at: new Date() }] : []];
            if (sql.includes('product_view_history')) return [[]];
            return [[{ id: 2, category_id: 1, category_name: 'Thú bông', name: 'Thú len', description: 'Len móc', price: 100000, stock_quantity: 2, status: 'active', favorite_count: 1, total_sold: 1 }]];
        } };
        const controller = createRecommendationController({ database });
        const res = responseRecorder();
        const token = jwt.sign({ id: 17, role: 'customer' }, 'recommendation-auth-test-secret');
        await controller.getForYou({ headers: { authorization: `Bearer ${token}` } }, res);
        const activity = calls.find((call) => call.sql.includes('activity.signal_strength'));
        const viewHistory = calls.find((call) => call.sql.includes('product_view_history'));
        assert.equal(res.statusCode, 200);
        assert.deepEqual(activity.params, [17, 17, 17]);
        assert.match(activity.sql, /SELECT f\.product_id, 5 AS signal_strength, 'favorite'/);
        assert.match(activity.sql, /SELECT ci\.product_id, 3 AS signal_strength, 'cart'/);
        assert.match(activity.sql, /CASE WHEN o\.order_status IN \('delivered', 'completed'\) THEN 'purchase' ELSE 'order' END AS behavior_type/);
        assert.match(activity.sql, /o\.order_status NOT IN \('cancelled', 'canceled'\)/);
        assert.match(activity.sql, /AND NOT EXISTS \([\s\S]*newer_item\.product_id = oi\.product_id/);
        assert.match(viewHistory.sql, /LEAST\(GREATEST\(history\.view_count - 1, 0\), 2\) \* 0\.25/);
        assert.match(viewHistory.sql, /history\.last_viewed_at AS event_at/);
        assert.equal(res.body.mode, 'personalized');
        assert.equal(res.body.meta.strategy, 'accumulated_multi_interest');
        assert.equal(res.body.meta.allocation.by_category.length, 1);
        assert.equal(res.body.meta.allocation.by_category[0].count, 1);
        assert.equal(res.body.meta.allocation.popular_fallback, 0);
        assert.deepEqual(res.body.interest_categories, [{ category_id: 1, category_name: 'Thú bông' }]);
        assert.ok(res.body.data.length <= 5);
        assert.equal(typeof res.body.data[0].is_favorited, 'boolean');
        assert.ok(res.body.data[0].reason);
        assert.equal('user_id' in res.body.data[0], false);
        assert.equal('email' in res.body.data[0], false);
    });
});

test('for-you marks favorites only from the current user signal rows', async () => {
    const product = { id: 2, category_id: 1, category_name: 'Thú len', name: 'Gấu len', description: 'Thú bông len', price: 120000, stock_quantity: 3, status: 'active', favorite_count: 2, total_sold: 1 };
    const database = { async execute(sql) {
        if (sql.includes('activity.signal_strength')) return [[{ ...product, signal_strength: 5, behavior_type: 'favorite', event_at: new Date() }]];
        if (sql.includes('product_view_history')) return [[]];
        return [[product]];
    } };
    const controller = createRecommendationController({ database, readUserId: () => 7 });
    const res = responseRecorder();
    await controller.getForYou({ headers: {}, query: {} }, res);
    assert.equal(res.body.data[0].is_favorited, true);
});

test('a newly registered customer without interactions gets popular fallback', async () => {
    await withJwtSecret(async () => {
        const calls = [];
        const database = { async execute(sql, params = []) {
            calls.push({ sql, params });
            if (sql.includes('activity.signal_strength') || sql.includes('product_view_history')) return [[]];
            return [[{ id: 2, category_id: 1, category_name: 'Thú bông', name: 'Thú len', description: 'Len móc', price: 100000, stock_quantity: 2, status: 'active', favorite_count: 2, total_sold: 3 }]];
        } };
        const controller = createRecommendationController({ database });
        const res = responseRecorder();
        const token = jwt.sign({ id: 24, role: 'customer' }, 'recommendation-auth-test-secret');
        await controller.getForYou({ headers: { authorization: `Bearer ${token}` } }, res);
        assert.equal(res.body.mode, 'popular');
        assert.equal(res.body.data[0].reason_code, 'popular');
        assert.deepEqual(res.body.interest_categories, []);
        assert.deepEqual(calls.find((call) => call.sql.includes('activity.signal_strength')).params, [24, 24, 24]);
    });
});

test('a different verified JWT cannot read another account’s behavior signals', async () => {
    await withJwtSecret(async () => {
        const calls = [];
        const database = { async execute(sql, params = []) {
            calls.push({ sql, params });
            if (sql.includes('activity.signal_strength')) return [[]];
            if (sql.includes('product_view_history')) return [[]];
            return [[{ id: 2, category_id: 1, category_name: 'Thú bông', name: 'Thú len', description: 'Len móc', price: 100000, stock_quantity: 2, status: 'active', favorite_count: 1, total_sold: 1 }]];
        } };
        const controller = createRecommendationController({ database });
        const res = responseRecorder();
        const token = jwt.sign({ id: 99, role: 'customer' }, 'recommendation-auth-test-secret');
        await controller.getForYou({ headers: { authorization: `Bearer ${token}` } }, res);
        const activity = calls.find((call) => call.sql.includes('activity.signal_strength'));
        assert.equal(res.body.mode, 'popular');
        assert.deepEqual(activity.params, [99, 99, 99]);
    });
});

test('two verified accounts rank from their own category signals', async () => {
    await withJwtSecret(async () => {
        const database = { async execute(sql, params = []) {
            if (sql.includes('activity.signal_strength')) {
                const firstAccount = Number(params[0]) === 17;
                return [[{
                    id: firstAccount ? 1 : 3,
                    category_id: firstAccount ? 1 : 2,
                    name: firstAccount ? 'Thú len' : 'Hoa len',
                    description: firstAccount ? 'Thú bông handmade' : 'Bó hoa handmade',
                    price: 100000,
                    category_name: firstAccount ? 'Thú len' : 'Hoa len',
                    signal_strength: 3,
                    behavior_type: 'favorite',
                    event_at: new Date(),
                }]];
            }
            if (sql.includes('product_view_history')) return [[]];
            return [[
                { id: 2, category_id: 1, category_name: 'Thú len', name: 'Thú len nhỏ', description: 'Thú bông handmade', price: 100000, stock_quantity: 2, status: 'active', favorite_count: 0, total_sold: 0 },
                { id: 4, category_id: 2, category_name: 'Hoa len', name: 'Bó hoa len', description: 'Bó hoa handmade', price: 100000, stock_quantity: 2, status: 'active', favorite_count: 0, total_sold: 0 },
            ]];
        } };
        const controller = createRecommendationController({ database });
        const first = responseRecorder();
        const second = responseRecorder();
        await controller.getForYou({ headers: { authorization: `Bearer ${jwt.sign({ id: 17 }, 'recommendation-auth-test-secret')}` } }, first);
        await controller.getForYou({ headers: { authorization: `Bearer ${jwt.sign({ id: 99 }, 'recommendation-auth-test-secret')}` } }, second);
        assert.equal(first.body.mode, 'personalized');
        assert.equal(second.body.mode, 'personalized');
        assert.equal(first.body.data[0].id, 2);
        assert.equal(second.body.data[0].id, 4);
    });
});

test('client recommendation context contributes only catalog-validated signals and searches', async () => {
    await withJwtSecret(async () => {
        const calls = [];
        const database = { async execute(sql, params = []) {
            calls.push({ sql, params });
            if (sql.includes('activity.signal_strength') || sql.includes('product_view_history')) return [[]];
            return [[
                { id: 2, category_id: 1, category_name: 'Thú len', name: 'Gấu len', description: 'Thú len móc', price: 100000, stock_quantity: 2, status: 'active', favorite_count: 0, total_sold: 0 },
                { id: 3, category_id: 2, category_name: 'Hoa len', name: 'Hoa len', description: 'Bó hoa móc', price: 400000, stock_quantity: 2, status: 'active', favorite_count: 0, total_sold: 0 },
            ]];
        } };
        const controller = createRecommendationController({ database });
        const res = responseRecorder();
        const now = Date.now();
        const context = JSON.stringify({
            interactions: [
                { product_id: 2, behavior_type: 'view', event_at: new Date(now - 1000).toISOString() },
                { product_id: 99999, behavior_type: 'favorite', event_at: new Date(now - 1000).toISOString() },
                { product_id: 3, behavior_type: 'order', event_at: new Date(now - 1000).toISOString() },
            ],
            searches: [{ query: 'hoa len', event_at: new Date(now - 1000).toISOString() }],
        });
        await controller.getForYou({ headers: {}, query: { context } }, res);
        assert.equal(res.body.mode, 'personalized');
        assert.deepEqual(new Set(res.body.interest_categories.map((entry) => entry.category_id)), new Set([1, 2]));
        assert.equal(res.body.data.some((entry) => entry.id === 99999), false);
        assert.equal(calls.some((call) => call.sql.includes('activity.signal_strength')), false);
    });
});

test('an invalid optional token falls back to public recommendations without activity lookup', async () => {
    await withJwtSecret(async () => {
        const calls = [];
        const database = { async execute(sql) {
            calls.push(sql);
            if (sql.includes('product_view_history')) return [[]];
            return [[{ id: 2, category_id: 1, category_name: 'Thú bông', name: 'Thú len', description: 'Len móc', price: 100000, stock_quantity: 2, status: 'active', favorite_count: 1, total_sold: 1 }]];
        } };
        const controller = createRecommendationController({ database });
        const res = responseRecorder();
        await controller.getForYou({ headers: { authorization: 'Bearer invalid-token' } }, res);
        assert.equal(res.body.mode, 'popular');
        assert.equal(calls.some((sql) => sql.includes('activity.signal_strength')), false);
    });
});
