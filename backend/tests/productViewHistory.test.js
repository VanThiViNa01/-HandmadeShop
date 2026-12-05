const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { verifyToken } = require('../src/middleware/authMiddleware');
const { createRecommendationController } = require('../src/controllers/recommendationController');

const responseRecorder = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
});

const withJwtSecret = async (run) => {
    const previous = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'product-view-test-secret';
    try { await run(); }
    finally {
        if (previous === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previous;
    }
};

test('view endpoint identity comes from verified JWT, not request body', async () => {
    await withJwtSecret(async () => {
        const calls = [];
        const database = { async execute(sql, params = []) {
            calls.push({ sql, params });
            if (sql.includes('SELECT id FROM products')) return [[{ id: 12 }]];
            return [{ affectedRows: 1 }];
        } };
        const controller = createRecommendationController({ database });
        const req = { headers: { authorization: `Bearer ${jwt.sign({ id: 41, role: 'customer' }, 'product-view-test-secret')}` }, params: { productId: '12' }, body: { user_id: 999 } };
        let nextCalled = false;
        verifyToken(req, responseRecorder(), () => { nextCalled = true; });
        assert.equal(nextCalled, true);
        const res = responseRecorder();
        await controller.recordView(req, res);
        const insert = calls.find((call) => call.sql.includes('INSERT INTO product_view_history'));
        assert.equal(res.statusCode, 200);
        assert.deepEqual(insert.params, [41, 12]);
    });
});

test('invalid JWT is rejected before view controller can run', async () => {
    await withJwtSecret(async () => {
        let nextCalled = false;
        const res = responseRecorder();
        verifyToken({ headers: { authorization: 'Bearer invalid-token' } }, res, () => { nextCalled = true; });
        assert.equal(res.statusCode, 401);
        assert.equal(nextCalled, false);
    });
});

test('view insert is an atomic 30 minute upsert and caps the stored counter', async () => {
    const calls = [];
    const database = { async execute(sql, params = []) {
        calls.push({ sql, params });
        if (sql.includes('SELECT id FROM products')) return [[{ id: 12 }]];
        return [{ affectedRows: 1 }];
    } };
    const controller = createRecommendationController({ database });
    await controller.recordView({ user: { id: 41, role: 'customer' }, params: { productId: '12' } }, responseRecorder());
    const insert = calls.find((call) => call.sql.includes('INSERT INTO product_view_history'));
    assert.match(insert.sql, /ON DUPLICATE KEY UPDATE/);
    assert.match(insert.sql, /INTERVAL 30 MINUTE/);
    assert.match(insert.sql, /view_count = LEAST\(view_count \+ IF/);
    assert.match(insert.sql, /last_counted_at = IF/);
});

test('invalid or nonexistent product is never written to view history', async () => {
    let writes = 0;
    const database = { async execute(sql) {
        if (sql.includes('SELECT id FROM products')) return [[]];
        writes += 1;
        return [{ affectedRows: 1 }];
    } };
    const controller = createRecommendationController({ database });
    const invalid = responseRecorder();
    await controller.recordView({ user: { id: 41, role: 'customer' }, params: { productId: 'abc' } }, invalid);
    assert.equal(invalid.statusCode, 400);
    const missing = responseRecorder();
    await controller.recordView({ user: { id: 41, role: 'customer' }, params: { productId: '12' } }, missing);
    assert.equal(missing.statusCode, 404);
    assert.equal(writes, 0);
});

test('missing view-history table fails closed for writes with a clear service response', async () => {
    const database = { async execute(sql) {
        if (sql.includes('SELECT id FROM products')) return [[{ id: 12 }]];
        const error = new Error('missing table');
        error.code = 'ER_NO_SUCH_TABLE';
        error.errno = 1146;
        throw error;
    } };
    const controller = createRecommendationController({ database });
    const res = responseRecorder();
    await controller.recordView({ user: { id: 41, role: 'customer' }, params: { productId: '12' } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'VIEW_HISTORY_UNAVAILABLE');
});

test('for-you keeps V1 signals when the optional view-history table is missing', async () => {
    const database = { async execute(sql) {
        if (sql.includes('activity.signal_strength')) {
            return [[{ id: 1, category_id: 1, name: 'Thú len', description: 'Móc len', price: 100000, category_name: 'Thú len', signal_strength: 3, behavior_type: 'favorite', event_at: new Date() }]];
        }
        if (sql.includes('product_view_history')) {
            const error = new Error('missing table');
            error.code = 'ER_NO_SUCH_TABLE';
            error.errno = 1146;
            throw error;
        }
        return [[{ id: 2, category_id: 1, name: 'Thú len nhỏ', description: 'Móc len', price: 100000, category_name: 'Thú len', stock_quantity: 2, status: 'active', favorite_count: 0, total_sold: 0 }]];
    } };
    const controller = createRecommendationController({ database, readUserId: () => 41 });
    const res = responseRecorder();
    await controller.getForYou({ headers: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'personalized');
    assert.deepEqual(res.body.data.map((product) => product.id), [2]);
});

test('guest for-you immediately includes the viewed product from local recommendation context', async () => {
    const now = new Date();
    const viewedProduct = {
        id: 41, category_id: 2, category_name: 'Hoa len', name: 'Hoa tulip',
        description: 'Bó hoa len thủ công', price: 350000,
        stock_quantity: 2, status: 'active', favorite_count: 0, total_sold: 0,
    };
    const similarProduct = { ...viewedProduct, id: 42, name: 'Bó hoa tulip len' };
    const database = { async execute(sql) {
        if (sql.includes('FROM products p') && sql.includes('LIMIT 500')) return [[viewedProduct, similarProduct]];
        assert.fail(`Guest request should not read account history: ${sql}`);
    } };
    const controller = createRecommendationController({ database, readUserId: () => null });
    const res = responseRecorder();
    await controller.getForYou({
        headers: {},
        query: { context: JSON.stringify({
            interactions: [{ product_id: 41, behavior_type: 'view', event_at: now.toISOString() }],
            searches: [],
        }) },
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'personalized');
    assert.equal(res.body.data[0].id, 41);
    assert.equal(res.body.data[0].reason_code, 'recently_viewed_product');
    assert.equal(res.body.data[0].reason, 'Bạn vừa xem sản phẩm này');
});

test('returning to for-you uses only this customer’s recent view and keeps the viewed item rankable', async () => {
    const now = new Date();
    const viewedProduct = {
        id: 25, category_id: 4, category_name: 'Hoa len', name: 'Hoa Bé Ngủ Ngoan',
        description: 'Hoa len móc thủ công quà tặng', price: 200000,
        stock_quantity: 3, status: 'active', favorite_count: 0, total_sold: 0,
    };
    const similarProduct = {
        ...viewedProduct, id: 26, name: 'Hoa Bé Ngủ Ngoan màu hồng',
    };
    const calls = [];
    const database = { async execute(sql, params = []) {
        calls.push({ sql, params });
        if (sql.includes('activity.signal_strength')) return [[]];
        if (sql.includes('FROM product_view_history history')) {
            return [[{ ...viewedProduct, signal_strength: 1, behavior_type: 'view', event_at: now }]];
        }
        return [[viewedProduct, similarProduct]];
    } };
    const controller = createRecommendationController({ database, readUserId: () => 73 });
    const res = responseRecorder();

    await controller.getForYou({ headers: {} }, res);

    const viewQuery = calls.find((call) => call.sql.includes('FROM product_view_history history'));
    assert.deepEqual(viewQuery.params, [73]);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'personalized');
    assert.equal(res.body.data[0].id, 25);
    assert.equal(res.body.data[0].reason_code, 'recently_viewed_product');
    assert.equal(res.body.data[0].reason, 'Bạn vừa xem sản phẩm này');
    assert.ok(res.body.data.some((product) => product.id === 25));
});
