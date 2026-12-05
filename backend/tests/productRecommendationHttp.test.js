const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createServer } = require('node:http');
const createRoutes = require('../src/routes/recommendationRoutes');

const products = [
    { id: 1, category_id: 1, category_name: 'Thú bông', name: 'Thú len nhỏ', description: 'Móc len thủ công', price: 100000, stock_quantity: 3, status: 'active', favorite_count: 2, total_sold: 5, image_url: '/uploads/1.jpg' },
    { id: 2, category_id: 1, category_name: 'Thú bông', name: 'Thú len mini', description: 'Món quà len', price: 110000, stock_quantity: 2, status: 'active', favorite_count: 1, total_sold: 2, image_url: '/uploads/2.jpg' },
];

const startApp = async (userId = null) => {
    const app = express();
    const calls = [];
    const database = { async execute(sql, params = []) {
        calls.push({ sql, params });
        if (sql.includes('activity.signal_strength')) return [userId ? [{ ...products[0], signal_strength: 3, behavior_type: 'favorite', event_at: new Date() }] : []];
        if (sql.includes('product_view_history')) return [[]];
        if (sql.includes('WHERE p.id = ?')) return [Number(params[0]) === 999 ? [] : [{ ...products[0] }]];
        return [products];
    } };
    app.use('/api/recommendations', createRoutes({ database, readUserId: () => userId }));
    const server = createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    return { server, calls, baseUrl: `http://127.0.0.1:${address.port}/api/recommendations` };
};

test('public for-you endpoint works for guests and only returns public product fields', async (t) => {
    const app = await startApp();
    t.after(() => app.server.close());
    const response = await fetch(`${app.baseUrl}/for-you`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.mode, 'popular');
    assert.deepEqual(body.meta, { source: 'popular', personalized: false, strategy: 'popular_fallback', allocation: { by_category: [], popular_fallback: 0 }, interest_categories: [] });
    assert.deepEqual(body.interest_categories, []);
    assert.ok(body.data[0].reason);
    assert.ok(body.data.length > 0);
    assert.ok(body.data.length <= 5);
    assert.ok(body.data.every((product) => product.is_favorited === false));
    assert.equal('email' in body.data[0], false);
    assert.equal('user_id' in body.data[0], false);
    assert.equal(app.calls.some((call) => call.sql.includes('activity.signal_strength')), false);
});

test('similar endpoint returns 404 for a missing product without leaking query details', async (t) => {
    const app = await startApp();
    t.after(() => app.server.close());
    const response = await fetch(`${app.baseUrl}/similar/999`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).success, false);
});

test('authenticated behavior is used only through the current user context', async (t) => {
    const app = await startApp(17);
    t.after(() => app.server.close());
    const response = await fetch(`${app.baseUrl}/for-you`);
    const body = await response.json();
    const activityCall = app.calls.find((call) => call.sql.includes('activity.signal_strength'));
    assert.equal(body.mode, 'personalized');
    assert.deepEqual(activityCall.params, [17, 17, 17]);
    assert.ok(body.data.every((row) => !('user_id' in row) && !('email' in row)));
});

test('need endpoint rejects invalid query and returns matching products without modifying data', async (t) => {
    const app = await startApp();
    t.after(() => app.server.close());
    const invalid = await fetch(`${app.baseUrl}/by-need?query=x`);
    assert.equal(invalid.status, 400);
    const valid = await fetch(`${app.baseUrl}/by-need?query=${encodeURIComponent('thú len')}`);
    const body = await valid.json();
    assert.equal(valid.status, 200);
    assert.ok(body.data.every((row) => row.recommendation_score > 0));
    assert.equal(app.calls.every((call) => /^\s*SELECT/i.test(call.sql)), true);
});
