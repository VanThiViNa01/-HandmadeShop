const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/database');
const { getDashboardSummary } = require('../src/controllers/dashboardController');

test('dashboard endpoint aggregates only confirmed payments and separates active from cancelled orders', async () => {
    const originalExecute = db.execute;
    const queries = [];
    db.execute = async (sql) => {
        queries.push(sql);
        if (sql.includes('COUNT(*) AS total')) return [[{ total: sql.includes("order_status = 'pending'") ? 0 : 3 }], []];
        if (sql.includes('SUM(amount)')) {
            const total = sql.includes('DATE(paid_at) = CURDATE()') ? 20
                : sql.includes('YEAR(paid_at)') ? 50 : 100;
            return [[{ total }], []];
        }
        if (sql.includes('LEFT JOIN payments')) return [[
            { order_status: 'processing', total_amount: '480.00', paid_amount: '225.00' },
            { order_status: 'pending', total_amount: '100.00', paid_amount: '0.00' },
            { order_status: 'cancelled', total_amount: '200.00', paid_amount: '40.00' }
        ], []];
        return [[], []];
    };

    const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };

    try {
        await getDashboardSummary({}, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.data.revenue, {
            expected: 580,
            collected: 100,
            activeCollected: 225,
            receivable: 355,
            activeOrderCount: 2,
            cancelledCollected: 40,
            overCollected: 0,
            today: 20,
            thisMonth: 50
        });
        assert.ok(queries.filter((sql) => sql.includes('SUM(amount)')).every((sql) => sql.includes("status = 'paid'")));
        assert.ok(queries.some((sql) => sql.includes('LEFT JOIN payments') && sql.includes("p.status = 'paid'")));
    } finally {
        db.execute = originalExecute;
    }
});
