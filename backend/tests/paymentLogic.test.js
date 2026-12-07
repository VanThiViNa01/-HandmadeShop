const test = require('node:test');
const assert = require('node:assert/strict');
const { cents, decimal, depositCents, paymentState, paymentView, confirmPayment, requirePaymentSchema } = require('../src/services/paymentService');
const { harness, order, pending, payload } = require('./helpers/paymentHarness');
const { transferState } = require('../src/services/ordinaryTransferService');
const confirm = (h, body = payload()) => confirmPayment(h.db, { orderId: 1, adminId: 9, body });
const rejects409 = (promise) => assert.rejects(promise, (e) => e.status === 409);

test('exact cents, existing whole-VND deposit rounding and shipping in balance', () => {
    assert.equal(decimal(cents('9999999999.99')), '9999999999.99');
    assert.equal(decimal(depositCents('49001.00')), '24501.00');
    assert.equal(decimal(depositCents('49000.99')), '24500.00');
    assert.equal(decimal(paymentState(order(), [pending()]).amount), '200000.00');
    for (const value of [undefined, null, '', '-1', 'Infinity', 'NaN', '1e3', '1.001', '10000000000']) assert.throws(() => cents(value));
});

test('legacy bank transfer reconciles a voucher-adjusted total', () => {
    const orderRow = { id: 1, custom_request_id: null, payment_method: 'bank_transfer', order_status: 'pending',
        cancel_request_status: null, subtotal: '1000.00', discount_amount: '150.00', shipping_fee: '30.00',
        total_amount: '880.00', payment_status: 'pending' };
    const payment = { id: 2, order_id: 1, payment_method: 'bank_transfer', amount: '880.00', status: 'pending', paid_at: null };
    assert.equal(transferState(orderRow, [payment]).total, 88000n);
    assert.throws(() => transferState({ ...orderRow, total_amount: '1030.00' }, [payment]), { status: 409 });
});

test('shipping voucher discount is included in payment total and cannot exceed shipping fee', () => {
    const orderRow = { id: 1, custom_request_id: null, payment_method: 'bank_transfer', order_status: 'pending',
        cancel_request_status: null, subtotal: '1000.00', discount_amount: '100.00', shipping_fee: '30.00',
        shipping_discount_amount: '20.00', total_amount: '910.00', payment_status: 'pending' };
    const receipt = { id: 2, order_id: 1, payment_method: 'bank_transfer', amount: '910.00', status: 'pending', paid_at: null };
    assert.equal(transferState(orderRow, [receipt]).total, 91000n);
    assert.equal(paymentState(orderRow, [receipt]).amount, 91000n);
    assert.throws(() => paymentState({ ...orderRow, shipping_discount_amount: '31.00' }, [receipt]), { status: 409 });
});

test('pending/unpaid never contribute to collected revenue or paid amount', () => {
    for (const status of ['pending', 'unpaid']) assert.equal(paymentState(order(), [pending({ status })]).paid, 0n);
});

test('deposit then balance records two exact receipts and preserves original deposit', async () => {
    const h = harness();
    await confirm(h);
    const deposit = structuredClone(h.store.state.payments[0]);
    assert.equal(h.store.state.orders[0].payment_status, 'deposit_paid');
    assert.equal(paymentView(h.store.state.orders[0], h.store.state.payments, true).next_payment_amount, '230000.00');
    await confirm(h, payload({ payment_scope: 'balance', amount: '230000.00', expected_paid_amount: '200000.00', confirmation_key: 'confirmation-balance-001' }));
    assert.deepEqual(h.store.state.payments[0], deposit);
    assert.equal(h.store.state.payments.length, 2);
    assert.equal(h.store.state.orders[0].payment_status, 'paid');
    assert.equal(paymentState(h.store.state.orders[0], h.store.state.payments).paid, 43000000n);
});

test('Handmade balance may use COD while deposit stays bank transfer and shipping is counted once', () => {
    const orderRow = order({ payment_status: 'deposit_paid', order_status: 'confirmed' });
    const deposit = pending({ payment_stage: 'deposit', status: 'paid', paid_at: 'deposit-paid', amount: '200000.00' });
    const balance = pending({ id: 2, payment_stage: 'balance', payment_method: 'cod', status: 'unpaid',
        paid_at: null, amount: '230000.00' });
    const state = paymentState(orderRow, [deposit, balance]);
    assert.equal(state.stage, 'balance');
    assert.equal(decimal(state.amount), '230000.00'); // product remainder plus the 30,000 shipping fee
    assert.equal(state.paid, 20000000n);
    assert.throws(() => paymentState(orderRow, [
        { ...deposit, payment_method: 'cod' }, balance,
    ]), { status: 409 });
    assert.throws(() => paymentState(orderRow, [deposit, { ...balance, amount: '200000.00' }]), { status: 409 });
    assert.equal(paymentView(orderRow, [deposit, balance], true).next_payment_method, 'cod');
    assert.equal(paymentView(orderRow, [deposit, balance], true).can_change_payment_method, true);
    assert.equal(paymentView({ ...orderRow, order_status: 'shipping' }, [deposit, balance], true).can_change_payment_method, false);
    assert.equal(paymentView({ ...orderRow, cancel_request_status: 'pending' }, [deposit, balance], true).can_change_payment_method, false);
});

test('Handmade COD balance is confirmable only while shipping and idempotent after collection', async () => {
    const deposit = pending({ payment_stage: 'deposit', status: 'paid', paid_at: 'deposit-paid', amount: '200000.00' });
    const balance = pending({ id: 2, payment_stage: 'balance', payment_method: 'cod', status: 'unpaid',
        paid_at: null, amount: '230000.00' });
    const h = harness({ initialOrder: order({ payment_status: 'deposit_paid', order_status: 'confirmed' }), payments: [deposit, balance] });
    const body = payload({ payment_scope: 'balance', amount: '230000.00', expected_paid_amount: '200000.00', confirmation_key: 'handmade-cod-balance-01' });
    const before = structuredClone(h.store.state);
    await rejects409(confirm(h, body));
    assert.deepEqual(h.store.state, before);
    h.store.state.orders[0].order_status = 'shipping';
    await confirm(h, body);
    assert.equal(h.store.state.payments.filter((payment) => payment.status === 'paid').length, 2);
    assert.equal(h.store.state.orders[0].payment_status, 'paid');
    const paid = structuredClone(h.store.state);
    assert.equal((await confirm(h, body)).replayed, true);
    assert.deepEqual(h.store.state, paid);
});

test('lost response replay returns success without any additional receipt', async () => {
    const h = harness(); await confirm(h);
    const before = structuredClone(h.store.state);
    assert.equal((await confirm(h)).replayed, true);
    assert.deepEqual(h.store.state, before);
});

test('cancelled order cannot be confirmed through an idempotent replay', async () => {
    const h = harness();
    await confirm(h);
    h.store.state.orders[0].order_status = 'cancelled';
    const before = structuredClone(h.store.state);
    await rejects409(confirm(h));
    assert.deepEqual(h.store.state, before);
});

test('second deposit with different key never becomes balance, even if balance amount is sent', async () => {
    const h = harness(); await confirm(h);
    const before = structuredClone(h.store.state);
    await rejects409(confirm(h, payload({ confirmation_key: 'different-key-0001' })));
    await rejects409(confirm(h, payload({ amount: '230000.00', expected_paid_amount: '200000.00', confirmation_key: 'different-key-0002' })));
    assert.deepEqual(h.store.state, before);
});

test('confirmation key cannot be reused with changed stage, amount, paid-before or order', async () => {
    const h = harness(); await confirm(h);
    for (const patch of [{ payment_scope: 'balance' }, { amount: '1.00' }, { expected_paid_amount: '1.00' }]) await rejects409(confirm(h, payload(patch)));
    h.store.state.orders.push(order({ id: 2 }));
    await rejects409(confirmPayment(h.db, { orderId: 2, adminId: 9, body: payload() }));
});

test('two simultaneous same-key confirmations collect only once', async () => {
    const h = harness();
    const results = await Promise.all([confirm(h), confirm(h)]);
    assert.equal(results.filter((r) => r.replayed).length, 1);
    assert.equal(h.store.state.payments.length, 1);
});

test('two admins with different keys cannot collect the same stage twice', async () => {
    const h = harness();
    const results = await Promise.allSettled([confirm(h), confirm(h, payload({ confirmation_key: 'admin-two-key-0001' }))]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(h.store.state.payments.length, 1);
});

test('legacy paid deposit stays byte-for-byte unchanged when collecting balance', async () => {
    const original = pending({ payment_stage: null, status: 'paid', paid_at: '2026-01-01', transaction_code: 'old-ref' });
    const h = harness({ initialOrder: order({ payment_status: 'deposit_paid' }), payments: [original] });
    await confirm(h, payload({ payment_scope: 'balance', amount: '230000.00', expected_paid_amount: '200000.00' }));
    assert.deepEqual(h.store.state.payments[0], original);
});

test('legacy pending is confirmed without changing amount; mismatched pending is untouched', async () => {
    const h = harness({ payments: [pending({ payment_stage: null })] });
    await confirm(h); assert.equal(h.store.state.payments[0].amount, '200000.00');
    const bad = harness({ payments: [pending({ payment_stage: null, amount: '199999.00' })] });
    const before = structuredClone(bad.store.state);
    await rejects409(confirm(bad)); assert.deepEqual(bad.store.state, before);
});

test('empty status, missing paid_at, failed attempts, mismatched sums and overpaid data are blocked', async () => {
    const cases = [
        { initialOrder: order({ payment_status: '' }) },
        { initialOrder: order({ total_amount: '1.00' }) },
        { payments: [pending({ status: 'failed' })] },
        { initialOrder: order({ payment_status: 'deposit_paid' }), payments: [pending({ status: 'paid', paid_at: null })] },
        { initialOrder: order({ payment_status: 'paid' }), payments: [pending({ payment_stage: null, status: 'paid', paid_at: 'old', amount: '430001.00' })] },
    ];
    for (const setup of cases) {
        const h = harness(setup); const before = structuredClone(h.store.state);
        await rejects409(confirm(h)); assert.deepEqual(h.store.state, before);
    }
});

test('ordinary bank transfer confirms while pending and COD confirms only while shipping', async () => {
    for (const method of ['cod', 'bank_transfer']) {
        const h = harness({ initialOrder: order({ custom_request_id: null, payment_method: method,
            order_status: 'pending' }),
            payments: [pending({ payment_method: method, payment_stage: 'full', amount: '430000.00', status: method === 'cod' ? 'unpaid' : 'pending' })] });
        assert.equal(paymentState(h.store.state.orders[0], h.store.state.payments).paid, 0n);
        if (method === 'cod') {
            const before = structuredClone(h.store.state);
            await rejects409(confirm(h, payload({ payment_scope: 'full', amount: '430000.00' })));
            assert.deepEqual(h.store.state, before);
            h.store.state.orders[0].order_status = 'shipping';
        }
        await confirm(h, payload({ payment_scope: 'full', amount: '430000.00' }));
        assert.equal(h.store.state.orders[0].payment_status, 'paid');
        assert.equal(h.store.state.orders[0].order_status, method === 'cod' ? 'shipping' : 'confirmed');
        await rejects409(confirm(h, payload({ payment_scope: 'full', amount: '430000.00', confirmation_key: 'new-full-key-0001' })));
    }
});

test('ordinary transfer admin confirmation marks its report confirmed in the same transaction', async () => {
    const report = { id: 31, order_id: 1, payment_id: 1, status: 'reported', reviewed_by: null, reviewed_at: null };
    const h = harness({ initialOrder: order({ custom_request_id: null, payment_method: 'bank_transfer',
        order_status: 'pending' }), payments: [pending({ payment_stage: 'full', amount: '430000.00' })], reports: [report] });
    await confirm(h, payload({ payment_scope: 'full', amount: '430000.00' }));
    assert.equal(h.store.state.payments[0].status, 'paid');
    assert.equal(h.store.state.orders[0].payment_status, 'paid');
    assert.equal(h.store.state.reports[0].status, 'confirmed');
    assert.equal(h.store.state.reports[0].reviewed_by, 9);

    const failed = harness({ initialOrder: order({ custom_request_id: null, payment_method: 'bank_transfer',
        order_status: 'pending' }), payments: [pending({ payment_stage: 'full', amount: '430000.00' })],
        reports: [report], failReportUpdate: true });
    await assert.rejects(confirm(failed, payload({ payment_scope: 'full', amount: '430000.00' })));
    assert.equal(failed.store.state.payments[0].status, 'pending');
    assert.equal(failed.store.state.orders[0].payment_status, 'pending');
    assert.equal(failed.store.state.reports[0].status, 'reported');
});

test('COD is blocked before shipping and after delivery, without changing payment or order', async () => {
    for (const status of ['pending', 'confirmed', 'processing', 'ready', 'delivered', 'cancelled']) {
        const h = harness({ initialOrder: order({ custom_request_id: null, payment_method: 'cod', order_status: status }),
            payments: [pending({ payment_method: 'cod', payment_stage: 'full', amount: '430000.00', status: 'unpaid' })] });
        const before = structuredClone(h.store.state);
        await rejects409(confirm(h, payload({ payment_scope: 'full', amount: '430000.00' })));
        assert.deepEqual(h.store.state, before, status);
    }
});

test('old full receipt is preserved and no new charge is offered', () => {
    const view = paymentView(order({ payment_status: 'paid' }), [pending({ payment_stage: null, status: 'paid', paid_at: 'old', amount: '430000.00' })], true);
    assert.equal(view.next_payment_stage, null); assert.equal(view.payment_blocked_reason, null);
});

test('cancelled orders, stale paid-before, wrong amount and balance-before-deposit cannot write', async () => {
    for (const [setup, body] of [
        [{ initialOrder: order({ order_status: 'cancelled' }) }, payload()],
        [{}, payload({ expected_paid_amount: '1.00' })], [{}, payload({ amount: '200001.00' })],
        [{}, payload({ payment_scope: 'balance', amount: '230000.00' })],
    ]) { const h = harness(setup); await rejects409(confirm(h, body)); assert.equal(h.store.state.payments[0].status, 'pending'); }
});

test('missing explicit scope/key/amount is rejected before connecting', async () => {
    const db = { getConnection() { throw new Error('Must not connect'); } };
    for (const body of [{}, payload({ payment_scope: 'auto' }), payload({ confirmation_key: '' }), payload({ amount: undefined })]) {
        await assert.rejects(confirmPayment(db, { orderId: 1, adminId: 9, body }), (e) => e.status === 400);
    }
});

test('incompatible schema blocks before payment/order writes', async () => {
    const h = harness({ incompatible: true });
    await assert.rejects(confirm(h), (e) => e.status === 503);
    assert.equal(h.store.calls.some((sql) => /^(INSERT|UPDATE|DELETE)/.test(sql)), false);
    assert.equal(paymentView(order(), [pending()], false).next_payment_stage, null);
});

test('failure before commit rolls back receipt and order status together', async () => {
    const h = harness({ failOrderUpdate: true }); const before = structuredClone(h.store.state);
    await assert.rejects(confirm(h), /Simulated SQL failure/); assert.deepEqual(h.store.state, before);
});

test('schema gate rejects partial migrations, surviving order unique, wrong collation and nontransactional tables', async () => {
    for (const kind of ['stage-column', 'old-unique', 'collation', 'engine']) {
        const h = harness(); const conn = await h.db.getConnection(); const execute = conn.execute.bind(conn);
        conn.execute = async (sql, params) => {
            const [rows] = await execute(sql, params);
            if (kind === 'stage-column' && sql.includes('COLUMN_TYPE')) return [rows.filter((r) => r.COLUMN_NAME !== 'payment_stage')];
            if (kind === 'old-unique' && sql.includes('STATISTICS')) return [[...rows, { INDEX_NAME: 'old', NON_UNIQUE: 0, COLUMN_NAME: 'order_id', SEQ_IN_INDEX: 1 }]];
            if (kind === 'collation' && sql.includes('COLLATION_NAME')) return [[{ COLLATION_NAME: 'ascii_general_ci' }]];
            if (kind === 'engine' && sql.includes('information_schema.TABLES')) return [rows.map((r) => ({ ...r, ENGINE: 'MyISAM' }))];
            return [rows];
        };
        await assert.rejects(requirePaymentSchema(conn), (e) => e.status === 503, kind);
    }
});

test('paid amount with empty order status exposes reconciliation reason and no payable stage', () => {
    const historical = pending({ payment_stage: null, amount: '24501.00', status: 'paid', paid_at: 'old' });
    const view = paymentView(order({ subtotal: '49001.00', shipping_fee: '15000.00', total_amount: '64001.00', payment_status: '' }), [historical], true);
    assert.equal(view.next_payment_stage, null); assert.match(view.payment_blocked_reason, /đối soát/);
});
