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
            if (sql.includes('activity.signal_strength')) return [Number(params[0]) === 17 ? [{ id: 1, category_id: 1, signal_strength: 3, behavior_type: 'favorite', event_at: new Date() }] : []];
            if (sql.includes('product_view_history')) return [[]];
            return [[{ id: 2, category_id: 1, category_name: 'Thú bông', name: 'Thú len', description: 'Len móc', price: 100000, stock_quantity: 2, status: 'active', favorite_count: 1, total_sold: 1 }]];
        } };
        const controller = createRecommendationController({ database });
        const res = responseRecorder();
        const token = jwt.sign({ id: 17, role: 'customer' }, 'recommendation-auth-test-secret');
        await controller.getForYou({ headers: { authorization: `Bearer ${token}` } }, res);
        const activity = calls.find((call) => call.sql.includes('activity.signal_strength'));
        assert.equal(res.statusCode, 200);
        assert.deepEqual(activity.params, [17, 17, 17]);
        assert.equal('user_id' in res.body.data[0], false);
        assert.equal('email' in res.body.data[0], false);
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
