const test = require('node:test');
const assert = require('node:assert/strict');
const { memoryHarness, defaultOrder, receipt, request, response } = require('./helpers/cancellationHarness');
const admin = { id: 9, role: 'admin' };
const call = async (h, method, req = request()) => { const res = response(); await h.controller[method](req, res); return res; };

test('customer unpaid cancellation restores stock once and does not touch payments', async () => {
    const h = memoryHarness({ payments: [receipt({ status: 'pending' })] });
    const original = structuredClone(h.store.state.payments);
    assert.equal((await call(h, 'cancelMyOrder')).statusCode, 200);
    assert.equal(h.store.state.order.order_status, 'cancelled'); assert.equal(h.store.state.stock, 12);
    assert.deepEqual(h.store.state.payments, original);
    assert.equal((await call(h, 'cancelMyOrder')).statusCode, 409); assert.equal(h.store.state.stock, 12);
});

test('actual paid receipt blocks direct customer and admin cancellation for deposit/full/empty/stale statuses', async () => {
    for (const [status, amount] of [['deposit_paid','24501.00'], ['paid','64001.00'], ['','24501.00'], ['pending','24501.00'], ['unpaid','24501.00']]) {
        for (const custom_request_id of [14, null]) {
            const h = memoryHarness({ order: defaultOrder({ payment_status: status, custom_request_id }), payments: [receipt({ amount })] });
            const before = structuredClone(h.store.state);
            assert.equal((await call(h, 'cancelMyOrder')).statusCode, 409);
            assert.equal((await call(h, 'updateOrderStatus', request({ order_status: 'cancelled' }, admin))).statusCode, 409);
            assert.deepEqual(h.store.state, before);
            assert.ok(h.store.calls.some((sql) => sql.includes("status = 'paid'") && sql.includes('FOR UPDATE')));
        }
    }
});

test('even anomalous paid amounts cannot enter unpaid cancellation; paid order flag without receipts needs reconciliation', async () => {
    for (const amount of ['0.00', '-1.00', 'bad']) {
        const h = memoryHarness({ order: defaultOrder({ payment_status: '' }), payments: [receipt({ amount })] });
        assert.equal((await call(h, 'cancelMyOrder')).statusCode, 409);
    }
    const h = memoryHarness({ order: defaultOrder({ payment_status: 'paid' }) });
    assert.equal((await call(h, 'cancelMyOrder')).statusCode, 409);
});

test('owner check applies to direct cancellation and request cancellation', async () => {
    const h = memoryHarness({ payments: [receipt()] }); const before = structuredClone(h.store.state);
    for (const method of ['cancelMyOrder', 'requestCancelMyOrder']) {
        assert.equal((await call(h, method, request({ reason: 'please cancel' }, { id: 8, role: 'customer' }))).statusCode, 404);
    }
    assert.deepEqual(h.store.state, before);
});

test('only pending orders can be cancelled directly; requests/resolutions reject terminal states', async () => {
    for (const order_status of ['confirmed', 'processing', 'ready', 'shipping', 'delivered', 'completed', 'cancelled', 'unknown']) {
        const h = memoryHarness({ order: defaultOrder({ order_status }) });
        assert.equal((await call(h, 'cancelMyOrder')).statusCode, 409);
    }
    for (const order_status of ['delivered', 'completed', 'cancelled', 'unknown']) {
        const h = memoryHarness({ order: defaultOrder({ order_status, cancel_request_status: 'pending' }), payments: [receipt()] });
        assert.equal((await call(h, 'requestCancelMyOrder', request({ reason: 'cancel' }))).statusCode, 400);
        assert.equal((await call(h, 'resolveOrderCancelRequest', request({ decision: 'accepted', reason: 'reviewed' }, admin))).statusCode, 409);
    }
});

test('paid handmade with empty status can request and receive controlled admin decision without altering receipts', async () => {
    const h = memoryHarness({ order: defaultOrder({ payment_status: '' }), payments: [receipt()] });
    const payments = structuredClone(h.store.state.payments);
    assert.equal((await call(h, 'requestCancelMyOrder', request({ reason: 'please cancel' }))).statusCode, 200);
    assert.equal(h.store.state.order.order_status, 'pending'); assert.equal(h.store.state.order.cancel_request_status, 'pending');
    assert.equal((await call(h, 'resolveOrderCancelRequest', request({ decision: 'accepted', reason: 'manual review, no automatic refund' }, admin))).statusCode, 200);
    assert.equal(h.store.state.order.order_status, 'cancelled'); assert.equal(h.store.state.order.payment_status, '');
    assert.deepEqual(h.store.state.payments, payments);
});

test('ordinary paid orders are refused because controlled cancellation is not supported', async () => {
    const h = memoryHarness({ order: defaultOrder({ custom_request_id: null }), payments: [receipt()] });
    assert.equal((await call(h, 'requestCancelMyOrder', request({ reason: 'cancel' }))).statusCode, 400);
    assert.equal((await call(h, 'cancelMyOrder')).statusCode, 409);
});

test('unpaid request, resolution without request or receipts, and non-admin resolution are refused', async () => {
    const h = memoryHarness();
    assert.equal((await call(h, 'requestCancelMyOrder', request({ reason: 'cancel' }))).statusCode, 400);
    assert.equal((await call(h, 'resolveOrderCancelRequest', request({ decision: 'accepted', reason: 'review' }, admin))).statusCode, 400);
    const waiting = memoryHarness({ order: defaultOrder({ cancel_request_status: 'pending' }) });
    assert.equal((await call(waiting, 'resolveOrderCancelRequest', request({ decision: 'accepted', reason: 'review' }, admin))).statusCode, 409);
    assert.equal((await call(waiting, 'resolveOrderCancelRequest', request({ decision: 'accepted', reason: 'review' }))).statusCode, 403);
    assert.equal((await call(waiting, 'updateOrderStatus', request({ order_status: 'cancelled' }))).statusCode, 403);
});

test('two simultaneous customer/admin direct cancellations restore stock exactly once', async () => {
    const h = memoryHarness();
    const results = await Promise.all([call(h, 'cancelMyOrder'), call(h, 'updateOrderStatus', request({ order_status: 'cancelled' }, admin))]);
    assert.equal(results.filter((r) => r.statusCode === 200).length, 1); assert.equal(h.store.state.stock, 12);
});

test('duplicate or simultaneous requests produce only one pending request', async () => {
    const h = memoryHarness({ payments: [receipt()] });
    const results = await Promise.all([call(h, 'requestCancelMyOrder', request({ reason: 'cancel' })), call(h, 'requestCancelMyOrder', request({ reason: 'cancel' }))]);
    assert.equal(results.filter((r) => r.statusCode === 200).length, 1);
    assert.equal(h.store.state.writes, 1); assert.equal(h.store.state.order.order_status, 'pending');
});

test('concurrent admin decisions accept only once; cancelled orders cannot be reopened', async () => {
    const h = memoryHarness({ order: defaultOrder({ cancel_request_status: 'pending' }), payments: [receipt()] });
    const req = request({ decision: 'accepted', reason: 'reviewed' }, admin);
    const results = await Promise.all([call(h, 'resolveOrderCancelRequest', req), call(h, 'resolveOrderCancelRequest', req)]);
    assert.equal(results.filter((r) => r.statusCode === 200).length, 1); assert.equal(h.store.state.stock, 12);
    assert.equal((await call(h, 'updateOrderStatus', request({ order_status: 'pending' }, admin))).statusCode, 409);
});

test('rejected request preserves order, stock and all payment data', async () => {
    const h = memoryHarness({ order: defaultOrder({ cancel_request_status: 'pending' }), payments: [receipt()] });
    const payments = structuredClone(h.store.state.payments);
    assert.equal((await call(h, 'resolveOrderCancelRequest', request({ decision: 'rejected', reason: 'reviewed' }, admin))).statusCode, 200);
    assert.equal(h.store.state.order.order_status, 'pending'); assert.equal(h.store.state.stock, 10); assert.deepEqual(h.store.state.payments, payments);
});

test('database failure rolls back stock and order together', async () => {
    const h = memoryHarness({ failUpdate: true }); const before = structuredClone(h.store.state);
    assert.equal((await call(h, 'cancelMyOrder')).statusCode, 500); assert.deepEqual(h.store.state, before);
});
