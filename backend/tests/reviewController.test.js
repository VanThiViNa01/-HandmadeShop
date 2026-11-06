const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const paymentService = require('../src/services/paymentService');
const source = fs.readFileSync(path.join(__dirname, '../src/controllers/reviewController.js'), 'utf8');

const regularOrder = (patch = {}) => ({
    id: 41, user_id: 7, order_status: 'completed', custom_request_id: null,
    subtotal: '100000.00', shipping_fee: '30000.00', total_amount: '130000.00',
    payment_method: 'cod', payment_status: 'paid', ...patch,
});
const paidReceipt = (order, patch = {}) => ({
    id: 9, order_id: order.id, payment_method: order.payment_method,
    amount: order.total_amount, status: 'paid', paid_at: '2026-11-02 10:00:00', payment_stage: null, ...patch,
});

function harness({ order = regularOrder(), payments = [paidReceipt(order)], owner = 7,
    itemFound = true, productFound = true, existingReview = false } = {}) {
    const calls = [];
    const state = { commits: 0, rollbacks: 0, releases: 0, inserts: 0 };
    const connection = {
        async beginTransaction() {},
        async commit() { state.commits += 1; },
        async rollback() { state.rollbacks += 1; },
        release() { state.releases += 1; },
        async execute(sql, params) {
            calls.push({ sql, params });
            if (sql.includes('FROM orders')) return [[String(order.id) === String(params[0]) && String(order.user_id) === String(params[1]) ? order : null].filter(Boolean)];
            if (sql.includes('FROM payments')) return [payments];
            if (sql.includes('FROM order_items')) return [itemFound ? [{ id: 12 }] : []];
            if (sql.includes('FROM products')) return [productFound ? [{ id: params[0] }] : []];
            if (sql.includes('FROM reviews')) return [existingReview ? [{ id: 88 }] : []];
            if (sql.includes('INSERT INTO reviews')) { state.inserts += 1; return [{ insertId: 55 }]; }
            throw new Error(`Unexpected SQL: ${sql}`);
        },
    };
    const savedReview = { id: 55, user_id: owner, product_id: 5, order_id: order.id, rating: 5, comment: 'Đẹp', created_at: '2026-11-02', updated_at: '2026-11-02', customer_name: 'Khách test' };
    const db = {
        async getConnection() { return connection; },
        async execute(sql) {
            if (sql.includes('FROM reviews r')) return [[savedReview]];
            throw new Error(`Unexpected post-commit SQL: ${sql}`);
        },
    };
    const controllerModule = { exports: {} };
    vm.runInNewContext(source, {
        module: controllerModule,
        console: { error() {} },
        require(name) {
            if (name === '../config/database') return db;
            if (name === '../services/paymentService') return paymentService;
            throw new Error(`Unexpected dependency: ${name}`);
        },
    });
    return {
        calls, state, controller: controllerModule.exports,
        async create({ userId = 7, productId = 5, rating = 5, comment = 'Đẹp' } = {}) {
            const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
            await controllerModule.exports.createReview({ user: { id: userId }, body: { order_id: order.id, product_id: productId, rating, comment } }, res);
            return res;
        },
    };
}

test('permits a completed and fully confirmed COD order review', async () => {
    const h = harness(); const res = await h.create();
    assert.equal(res.statusCode, 201); assert.equal(h.state.inserts, 1); assert.equal(h.state.commits, 1);
});

test('permits a completed and fully confirmed bank transfer order review', async () => {
    const order = regularOrder({ payment_method: 'bank_transfer' });
    const h = harness({ order, payments: [paidReceipt(order)] }); const res = await h.create();
    assert.equal(res.statusCode, 201); assert.equal(h.state.inserts, 1);
});

test('permits Handmade only after both confirmed deposit and balance receipts total the order', async () => {
    const order = regularOrder({ custom_request_id: 22, subtotal: '400000.00', shipping_fee: '30000.00', total_amount: '430000.00', payment_method: 'bank_transfer' });
    const payments = [
        paidReceipt(order, { id: 10, amount: '200000.00', payment_stage: 'deposit' }),
        paidReceipt(order, { id: 11, amount: '230000.00', payment_stage: 'balance' }),
    ];
    const h = harness({ order, payments }); const res = await h.create();
    assert.equal(res.statusCode, 201); assert.equal(h.state.inserts, 1);
});

test('rejects unpaid and partially paid orders without writing a review', async (t) => {
    await t.test('unpaid ordinary transfer', async () => {
        const order = regularOrder({ payment_method: 'bank_transfer', payment_status: 'pending' });
        const h = harness({ order, payments: [paidReceipt(order, { status: 'pending', paid_at: null })] }); const res = await h.create();
        assert.equal(res.statusCode, 400); assert.equal(h.state.inserts, 0);
    });
    await t.test('Handmade deposit only; balance still pending', async () => {
        const order = regularOrder({ custom_request_id: 22, subtotal: '400000.00', shipping_fee: '30000.00', total_amount: '430000.00', payment_method: 'bank_transfer', payment_status: 'deposit_paid' });
        const payments = [
            paidReceipt(order, { id: 10, amount: '200000.00', payment_stage: 'deposit' }),
            paidReceipt(order, { id: 11, amount: '230000.00', status: 'pending', paid_at: null, payment_stage: 'balance' }),
        ];
        const h = harness({ order, payments }); const res = await h.create();
        assert.equal(res.statusCode, 400); assert.equal(h.state.inserts, 0);
    });
    await t.test('paid flag without confirmation timestamp is inconsistent and rejected', async () => {
        const order = regularOrder();
        const h = harness({ order, payments: [paidReceipt(order, { paid_at: null })] }); const res = await h.create();
        assert.equal(res.statusCode, 409); assert.equal(h.state.inserts, 0);
    });
});

test('rejects an order that has not reached completed, even if payment is full', async () => {
    const order = regularOrder({ order_status: 'delivered' });
    const h = harness({ order, payments: [paidReceipt(order)] }); const res = await h.create();
    assert.equal(res.statusCode, 400); assert.equal(h.state.inserts, 0);
});

test('rejects a different owner and a product absent from the order', async (t) => {
    await t.test('wrong owner', async () => {
        const order = regularOrder(); const h = harness({ order }); const res = await h.create({ userId: 8 });
        assert.equal(res.statusCode, 404); assert.equal(h.state.inserts, 0);
    });
    await t.test('product not in order', async () => {
        const h = harness({ itemFound: false }); const res = await h.create();
        assert.equal(res.statusCode, 403); assert.equal(h.state.inserts, 0);
    });
});

test('rejects a duplicate review for the same customer, product and order', async () => {
    const h = harness({ existingReview: true }); const res = await h.create();
    assert.equal(res.statusCode, 409); assert.equal(h.state.inserts, 0);
});

test('preserves rating and comment validation limits', async (t) => {
    await t.test('rating outside 1–5', async () => {
        const h = harness(); const res = await h.create({ rating: 6 });
        assert.equal(res.statusCode, 400); assert.equal(h.state.inserts, 0);
    });
    await t.test('comment over 1000 characters', async () => {
        const h = harness(); const res = await h.create({ comment: 'x'.repeat(1001) });
        assert.equal(res.statusCode, 400); assert.equal(h.state.inserts, 0);
    });
});
