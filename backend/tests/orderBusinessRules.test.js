const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const service = require('../src/services/paymentService');
const { memoryHarness, defaultOrder, receipt, request, response } = require('./helpers/cancellationHarness');
const base = { subtotal: '400000.00', shipping_fee: '30000.00', total_amount: '430000.00' };
const admin = { id: 9, role: 'admin' };
async function complete(patch, payments) {
    const h = memoryHarness({ order: defaultOrder({ ...base, payment_method: 'bank_transfer', order_status: 'delivered', ...patch }), payments });
    const res = response(); await h.controller.updateOrderStatus(request({ order_status: 'completed' }, admin), res);
    return { h, res };
}
async function updateStatus(patch, payments, nextStatus) {
    const h = memoryHarness({ order: defaultOrder({ ...base, payment_method: 'bank_transfer', ...patch }), payments });
    const res = response(); await h.controller.updateOrderStatus(request({ order_status: nextStatus }, admin), res);
    return { h, res };
}
test('Handmade completion rejects no receipt, deposit only and pending balance without any writes', async () => {
    for (const payments of [[], [receipt({ amount: '200000.00' })],
        [receipt({ amount: '200000.00' }), receipt({ id: 31, amount: '230000.00', status: 'pending' })]]) {
        const { h, res } = await complete({ payment_status: 'paid' }, payments);
        assert.equal(res.statusCode, 409); assert.equal(h.store.state.writes, 0);
    }
});
test('Handmade completion accepts exactly the full collected total including shipping when payment records and flag agree', async () => {
    const payments = [
        receipt({ amount: '200000.00', payment_method: 'bank_transfer', payment_stage: 'deposit', paid_at: '2026-11-02 10:00:00' }),
        receipt({ id: 31, amount: '230000.00', payment_method: 'bank_transfer', payment_stage: 'balance', paid_at: '2026-11-02 11:00:00' }),
    ];
    const { h, res } = await complete({ payment_status: 'paid' }, payments);
    assert.equal(res.statusCode, 200); assert.equal(h.store.state.order.order_status, 'completed');
    assert.deepEqual(h.store.state.payments, payments); assert.equal(h.store.state.order.payment_status, 'paid');
});
test('Handmade completion rejects missing shipping, invalid totals, negative and excess receipts', async () => {
    for (const [patch, payments] of [
        [{}, [receipt({ amount: '400000.00' })]],
        [{ total_amount: '420000.00' }, [receipt({ amount: '420000.00' })]],
        [{}, [receipt({ amount: '430001.00' })]],
        [{}, [receipt({ amount: '430001.00' }), receipt({ id: 31, amount: '-1.00' })]],
        [{}, [receipt({ amount: 'bad' })]],
    ]) {
        const { h, res } = await complete(patch, payments);
        assert.equal(res.statusCode, 409); assert.equal(h.store.state.writes, 0);
    }
});
test('Handmade cannot enter production or later delivery statuses before confirmed deposit', async () => {
    const starts = { processing: 'confirmed', ready: 'processing', shipping: 'ready', delivered: 'shipping' };
    for (const [nextStatus, current] of Object.entries(starts)) {
        const { h, res } = await updateStatus({ order_status: current, payment_status: 'pending' }, [], nextStatus);
        assert.equal(res.statusCode, 409, nextStatus); assert.equal(h.store.state.writes, 0, nextStatus);
        assert.equal(h.store.state.order.order_status, current, nextStatus);
    }
});
test('Handmade production gate accepts a valid confirmed deposit and a fully paid order', async () => {
    const deposit = receipt({ id: 31, order_id: 32, amount: '200000.00', payment_method: 'bank_transfer', paid_at: '2026-11-02 10:00:00', payment_stage: 'deposit' });
    const deposited = await updateStatus({ order_status: 'confirmed', payment_status: 'deposit_paid' }, [deposit], 'processing');
    assert.equal(deposited.res.statusCode, 200); assert.equal(deposited.h.store.state.order.order_status, 'processing');
    assert.equal(deposited.h.store.state.writes, 1);

    const balance = receipt({ id: 32, order_id: 32, amount: '230000.00', payment_method: 'bank_transfer', paid_at: '2026-11-02 11:00:00', payment_stage: 'balance' });
    const fullyPaid = await updateStatus({ order_status: 'confirmed', payment_status: 'paid' }, [deposit, balance], 'processing');
    assert.equal(fullyPaid.res.statusCode, 200); assert.equal(fullyPaid.h.store.state.order.order_status, 'processing');
});
test('Handmade production gate rejects mismatched or unconfirmed deposit records', async () => {
    const invalid = receipt({ id: 31, order_id: 32, amount: '200000.00', payment_method: 'bank_transfer', status: 'paid', paid_at: null, payment_stage: 'deposit' });
    const { h, res } = await updateStatus({ order_status: 'confirmed', payment_status: 'deposit_paid' }, [invalid], 'processing');
    assert.equal(res.statusCode, 409); assert.equal(h.store.state.writes, 0); assert.equal(h.store.state.order.order_status, 'confirmed');
});
test('Handmade statuses only advance one step; ordinary order status updates stay unchanged', async () => {
    const deposit = receipt({ id: 31, order_id: 32, amount: '200000.00', payment_method: 'bank_transfer', paid_at: '2026-11-02 10:00:00', payment_stage: 'deposit' });
    for (const [current, nextStatus] of [['confirmed', 'processing'], ['processing', 'ready'], ['ready', 'shipping'], ['shipping', 'delivered']]) {
        const { h, res } = await updateStatus({ order_status: current, payment_status: 'deposit_paid' }, [deposit], nextStatus);
        assert.equal(res.statusCode, 200, nextStatus); assert.equal(h.store.state.order.order_status, nextStatus);
    }
    for (const [current, nextStatus] of [['confirmed', 'ready'], ['ready', 'processing'], ['delivered', 'shipping'], ['completed', 'processing']]) {
        const { h, res } = await updateStatus({ order_status: current, payment_status: 'deposit_paid' }, [deposit], nextStatus);
        assert.equal(res.statusCode, 409, `${current} -> ${nextStatus}`); assert.equal(h.store.state.writes, 0);
    }
    const ordinary = await updateStatus({ custom_request_id: null, payment_method: 'cod', payment_status: 'unpaid', order_status: 'pending' }, [], 'confirmed');
    assert.equal(ordinary.res.statusCode, 200); assert.equal(ordinary.h.store.state.order.order_status, 'confirmed');
});

test('ordinary COD and transfer use sequential fulfillment actions and payment gates', async () => {
    const bankPaid = receipt({ id: 31, order_id: 32, amount: '430000.00', payment_method: 'bank_transfer',
        payment_stage: 'full', status: 'paid', paid_at: '2026-11-02 10:00:00' });
    const transferReady = await updateStatus({ custom_request_id: null, order_status: 'pending', payment_method: 'bank_transfer', payment_status: 'paid' }, [bankPaid], 'confirmed');
    assert.equal(transferReady.res.statusCode, 200);
    const transferUnpaid = await updateStatus({ custom_request_id: null, order_status: 'pending', payment_method: 'bank_transfer', payment_status: 'pending' }, [], 'confirmed');
    assert.equal(transferUnpaid.res.statusCode, 409);
    assert.equal(transferUnpaid.h.store.state.writes, 0);

    const codConfirmed = await updateStatus({ custom_request_id: null, order_status: 'pending', payment_method: 'cod', payment_status: 'unpaid' }, [], 'confirmed');
    assert.equal(codConfirmed.res.statusCode, 200);
    const codHandoff = await updateStatus({ custom_request_id: null, order_status: 'confirmed', payment_method: 'cod', payment_status: 'unpaid' }, [], 'shipping');
    assert.equal(codHandoff.res.statusCode, 200);
    const codDelivered = await updateStatus({ custom_request_id: null, order_status: 'shipping', payment_method: 'cod', payment_status: 'unpaid' }, [], 'delivered');
    assert.equal(codDelivered.res.statusCode, 200);
    const codCannotCompleteUnpaid = await updateStatus({ custom_request_id: null, order_status: 'delivered', payment_method: 'cod', payment_status: 'unpaid' }, [], 'completed');
    assert.equal(codCannotCompleteUnpaid.res.statusCode, 409);
    const codComplete = await updateStatus({ custom_request_id: null, order_status: 'delivered', payment_method: 'cod', payment_status: 'paid' },
        [{ ...bankPaid, payment_method: 'cod', payment_stage: 'full' }], 'completed');
    assert.equal(codComplete.res.statusCode, 200);

    const skipped = await updateStatus({ custom_request_id: null, order_status: 'pending', payment_method: 'cod', payment_status: 'unpaid' }, [], 'shipping');
    assert.equal(skipped.res.statusCode, 409);
    assert.equal(skipped.h.store.state.writes, 0);
});
test('ordinary order status behavior is preserved; completion remains admin-only and cancelled stays closed', async () => {
    const fullCod = receipt({ amount: '430000.00', payment_method: 'cod', payment_stage: 'full', paid_at: '2026-11-02 10:00:00' });
    const { res } = await complete({ custom_request_id: null, payment_method: 'cod', payment_status: 'paid' }, [fullCod]); assert.equal(res.statusCode, 200);
    const h = memoryHarness(); const denied = response();
    await h.controller.updateOrderStatus(request({ order_status: 'completed' }), denied);
    assert.equal(denied.statusCode, 403); assert.equal(h.store.state.writes, 0);
    const cancelled = await complete({ order_status: 'cancelled' }, [receipt({ amount: '430000.00' })]);
    assert.equal(cancelled.res.statusCode, 409);
});
function selectionHarness(patch = {}, payments = [], owner = 7, unresolvedEvents = []) {
    const order = { id: 1, user_id: owner, custom_request_id: 3, ...base, payment_status: 'unpaid', payment_method: null, order_status: 'pending', ...patch };
    const writes = [];
    const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {}, execute: async (sql, params) => {
        if (sql.includes('FROM orders')) return [Number(params[1]) === owner ? [order] : []];
        if (sql.includes('FROM payments')) return [payments];
        if (sql.includes('FROM payment_provider_events')) return [unresolvedEvents];
        if (/^(INSERT|UPDATE)/.test(sql)) { writes.push({ sql, params }); return [{ affectedRows: 1 }]; }
        throw Error('Unexpected SQL');
    } };
    let source = fs.readFileSync(require.resolve('../src/controllers/orderController'), 'utf8');
    const start = source.indexOf('const getOrderDetailById = async'); const end = source.indexOf('const normalizeCartItemIds', start);
    source = source.slice(0, start) + 'const getOrderDetailById = async () => ({});\n' + source.slice(end);
    const sandbox = { module: { exports: {} }, console: { error() {} }, require: name => {
        if (name === '../services/ordinaryCheckoutService') return require('../src/services/ordinaryCheckoutService');
        if (name === '../config/database') return { getConnection: async () => connection };
        if (name === '../services/paymentService') return { ...service, requirePaymentSchema: async () => {} };
        if (name === '../services/ordinaryTransferReportService') return { readLatestReport: async () => ({ available: false, report: null }), submitTransferReport: async () => {}, listPendingTransferReports: async () => [], markReportNotReceived: async () => {} };
        if (name === '../services/notificationService') return { createForUser: async () => false, notifyAdmins: async () => false };
        if (name === '../services/loyaltyService') return { createLoyaltyService: () => ({ awardForCompletedOrder: async () => ({ awarded: false, points: 0 }), environment: () => 'demo' }), calculateEarnedPoints: () => 0 };
        if (name === '../services/bankTransferQrConfig') return { getPublicBankTransferQrConfig: () => ({ mode: 'demo' }) };
        if (name === '../services/voucherService') return { lockVoucherForOrder: async () => null, voucherOrderColumnsState: async () => null, voucherFeatureState: async () => ({}) };
        if (name === '../services/sepayProviderEventService') return { listSePayEventsForOrder: async () => [] };
        if (name === '../services/ordinaryTransferReportService') return { readLatestReport: async () => null, submitTransferReport: async () => ({}), submitHandmadeBalanceTransfer: async () => ({}), listPendingTransferReports: async () => [], markReportNotReceived: async () => ({}) };
        if (name === '../utils/handmadeOrderMoney') return require('../src/utils/handmadeOrderMoney');
        if (name === '../utils/deliveryCoordinates') return require('../src/utils/deliveryCoordinates');
        throw Error('Unexpected dependency');
    } };
    vm.runInNewContext(source, sandbox);
    return { writes, select: async method => {
        const res = response(); await sandbox.module.exports.selectPaymentMethodForMyOrder({ params: { id: 1 }, user: { id: 7 }, body: { payment_method: method } }, res); return res;
    } };
}
test('cancelled ordinary and Handmade orders cannot select payment or create a payment', async () => {
    for (const custom_request_id of [null, 3]) {
        const h = selectionHarness({ custom_request_id, order_status: 'cancelled' });
        assert.equal((await h.select('bank_transfer')).statusCode, 409); assert.equal(h.writes.length, 0);
    }
});
test('Handmade deposit method remains bank transfer and cannot be changed through the balance selector', async () => {
    const order = { payment_method: 'bank_transfer' };
    for (const method of ['cod', 'bank_transfer']) {
        const attempt = selectionHarness(order);
        assert.equal((await attempt.select(method)).statusCode, 409);
        assert.equal(attempt.writes.length, 0);
    }
});
test('ordinary COD and transfer remain valid; ownership, previous receipts and paid flags block reselection', async () => {
    for (const method of ['cod', 'bank_transfer']) {
        const h = selectionHarness({ custom_request_id: null });
        assert.equal((await h.select(method)).statusCode, 200);
        assert.equal(h.writes[1].params[2], '430000.00');
    }
    for (const h of [selectionHarness({}, [], 8), selectionHarness({}, [{ id: 2, status: 'paid' }]),
        selectionHarness({ payment_status: 'deposit_paid' }), selectionHarness({ payment_method: 'bank_transfer' })]) {
        assert.ok((await h.select('bank_transfer')).statusCode >= 400); assert.equal(h.writes.length, 0);
    }
});

test('Handmade balance method changes require a confirmed deposit, unpaid balance and no unresolved SePay event', async () => {
    const deposit = receipt({ id: 20, amount: '200000.00', payment_method: 'bank_transfer', payment_stage: 'deposit', status: 'paid', paid_at: '2026-12-01 10:00:00' });
    const balance = receipt({ id: 21, amount: '230000.00', payment_method: 'bank_transfer', payment_stage: 'balance', status: 'pending' });
    const eligible = selectionHarness({ payment_method: 'bank_transfer', payment_status: 'deposit_paid', order_status: 'confirmed' }, [deposit, balance]);
    assert.equal((await eligible.select('cod')).statusCode, 200);
    assert.equal(eligible.writes[0].params[0], 'cod');

    for (const status of ['received', 'needs_review']) {
        const blocked = selectionHarness({ payment_method: 'bank_transfer', payment_status: 'deposit_paid', order_status: 'confirmed' }, [deposit, balance], 7,
            [{ id: 51, processing_status: status, review_status: status === 'needs_review' ? 'open' : 'not_required' }]);
        assert.equal((await blocked.select('cod')).statusCode, 409);
        assert.equal(blocked.writes.length, 0);
    }

    for (const patch of [
        { payment_status: 'paid' },
        { order_status: 'shipping' },
        { order_status: 'delivered' },
        { order_status: 'completed' },
        { order_status: 'cancelled' },
        { cancel_request_status: 'pending' },
    ]) {
        const blocked = selectionHarness({ payment_method: 'bank_transfer', payment_status: 'deposit_paid', order_status: 'confirmed', ...patch }, [deposit, balance]);
        assert.ok((await blocked.select('cod')).statusCode >= 400);
        assert.equal(blocked.writes.length, 0);
    }
});
