const test = require('node:test');
const assert = require('node:assert/strict');
const { createGetTopProducts } = require('../src/controllers/dashboardController');
const dashboardRoutes = require('../src/routes/dashboardRoutes');

const makeResponse = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});

test('top products query counts only delivered/completed product lines and maps quantity/revenue', async () => {
    let executed;
    const handler = createGetTopProducts({ db: { execute: async (sql, params) => {
        executed = { sql, params };
        return [[
            { productId: '12', productName: 'Hoa len', quantitySold: '8', revenue: '304000.00' },
            { productId: '4', productName: 'Móc khóa len', quantitySold: '3', revenue: '90000.00' }
        ], []];
    } } });
    const res = makeResponse();
    await handler({ query: { range: '30d', limit: '5' } }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data, [
        { productId: 12, productName: 'Hoa len', quantitySold: 8, revenue: 304000 },
        { productId: 4, productName: 'Móc khóa len', quantitySold: 3, revenue: 90000 }
    ]);
    assert.match(executed.sql, /o\.order_status IN \('delivered', 'completed'\)/);
    assert.match(executed.sql, /oi\.product_id IS NOT NULL/);
    assert.match(executed.sql, /SUM\(oi\.quantity\)/);
    assert.match(executed.sql, /SUM\(oi\.subtotal\)/);
    assert.match(executed.sql, /DATE_SUB\(NOW\(\), INTERVAL 30 DAY\)/);
    assert.doesNotMatch(executed.sql, /JOIN payments/i);
    assert.deepEqual(executed.params, [5]);
});

test('top products supports 7, 30, 90 days and all-time without unsafe SQL input', async () => {
    for (const [range, expectedSql] of [
        ['7d', 'INTERVAL 7 DAY'], ['30d', 'INTERVAL 30 DAY'], ['90d', 'INTERVAL 90 DAY'], ['all', null]
    ]) {
        let sql;
        const handler = createGetTopProducts({ db: { execute: async (query) => { sql = query; return [[], []]; } } });
        const res = makeResponse();
        await handler({ query: { range } }, res);
        assert.equal(res.statusCode, 200);
        if (expectedSql) assert.ok(sql.includes(expectedSql));
        else assert.doesNotMatch(sql, /DATE_SUB/);
    }
});

test('top products rejects invalid range and limit before querying', async () => {
    let queryCount = 0;
    const handler = createGetTopProducts({ db: { execute: async () => { queryCount += 1; return [[], []]; } } });
    for (const query of [{ range: '7d; DROP TABLE orders' }, { range: '30d', limit: '500' }]) {
        const res = makeResponse();
        await handler({ query }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.success, false);
    }
    assert.equal(queryCount, 0);
});

test('top products endpoint is registered behind JWT and admin middleware', () => {
    const layer = dashboardRoutes.stack.find((item) => item.route?.path === '/dashboard/top-products');
    assert.ok(layer, 'route must be mounted');
    assert.equal(layer.route.methods.get, true);
    assert.equal(layer.route.stack.length, 3);
});
