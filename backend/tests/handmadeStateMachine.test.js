const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { VERSION, STEP_LABELS, createState, transition, getProgress } = require('../src/services/handmadeStateMachine');
const NOW = '2026-10-25T12:00:00.000Z';
const owner = { id: 7, role: 'customer' }, admin = { id: 9, role: 'admin' }, system = { id: 'test-worker', role: 'system' };
const roles = { SUBMIT_REQUEST: owner, AI_GENERATION_STARTED: system, AI_SAMPLES_READY: system, AI_FAILED: system,
    SELECT_SAMPLE: owner, REQUEST_ADJUSTMENT: owner, SHOP_APPROVE_SAMPLE: admin, SHOP_REJECT_SAMPLE: admin,
    SHOP_REQUEST_REVISION: admin, SEND_QUOTATION: admin, ACCEPT_QUOTATION: owner, REJECT_QUOTATION: owner,
    CREATE_ORDER: system, CONFIRM_DEPOSIT: admin, START_PRODUCTION: admin, FINISH_PRODUCT: admin,
    CONFIRM_BALANCE: admin, SHIP_ORDER: admin, COMPLETE_ORDER: admin, CANCEL_REQUEST: owner };
const batch = (batchId = 10, firstSample = 101) => ({ id: batchId, requestId: 1, origin: 'ai', status: 'ready',
    options: Array.from({ length: 3 }, (_, index) => ({ id: firstSample + index, imageUrl: '/test-fixtures/not-real-ai-' + (firstSample + index) + '.png' })) });
function driver(initial = createState({ requestId: 1, customerId: 7 })) {
    let state = initial;
    return { get state() { return state; },
        step(type, payload = {}, evidence = {}, actor = roles[type]) {
            state = transition(state, { type, payload, expectedRevision: state.revision }, { actor, at: NOW, ...evidence });
            return state;
        } };
}
function withSamples() { const d = driver(); d.step('SUBMIT_REQUEST'); d.step('AI_GENERATION_STARTED'); d.step('AI_SAMPLES_READY', {}, { batch: batch() }); return d; }
function withSelection() { const d = withSamples(); d.step('SELECT_SAMPLE', { sampleId: 101 }); return d; }
function withApproval() { const d = withSelection(); d.step('SHOP_APPROVE_SAMPLE', { sampleId: 101 }); return d; }
function withQuote(pricing = {}) {
    const d = withApproval(); d.step('SEND_QUOTATION', { quoteId: 300, sampleId: 101, unitPrice: '200000.00', quantity: 2, shippingFee: '30000.00', ...pricing }); return d;
}
function withAcceptedQuote(pricing) { const d = withQuote(pricing); d.step('ACCEPT_QUOTATION', { quoteId: 300 }); return d; }
function withOrder(pricing) {
    const d = withAcceptedQuote(pricing); const quote = d.state.quotes[0];
    d.step('CREATE_ORDER', {}, { order: { id: 500, requestId: 1, customerId: 7, quoteId: 300, status: 'pending',
        subtotal: quote.subtotal, shippingFee: quote.shippingFee, total: quote.total } }); return d;
}
function receipt(d, stage = 'deposit', patch = {}) { return { id: stage === 'deposit' ? 600 : 601, orderId: 500,
    stage, amount: d.state.order[stage], status: 'paid', confirmedBy: 9, confirmedAt: NOW, ...patch }; }
function withDeposit() { const d = withOrder(); d.step('CONFIRM_DEPOSIT', {}, { receipt: receipt(d) }); return d; }
function withFinishedProduct() { const d = withDeposit(); d.step('START_PRODUCTION'); d.step('FINISH_PRODUCT'); return d; }
function withBalance() { const d = withFinishedProduct(); d.step('CONFIRM_BALANCE', {}, { receipt: receipt(d, 'balance') }); return d; }
const rejects = (fn, code) => assert.throws(fn, error => error.code === code);
const statuses = state => getProgress(state).steps.map(step => step.status);

test('module imports with no database, network, AI, filesystem or other dependencies', () => {
    const sandbox = { module: { exports: {} }, structuredClone, require() { throw Error('Unexpected dependency'); } };
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/services/handmadeStateMachine'), 'utf8'), sandbox);
    assert.equal(sandbox.module.exports.VERSION, 2); assert.equal(VERSION, 2);
});
test('a valid complete sequence requires explicit sample, shop, quote, order, paid receipts and delivery facts', () => {
    const d = withBalance(); d.step('SHIP_ORDER');
    d.step('COMPLETE_ORDER', {}, { delivery: { status: 'delivered', orderId: 500, confirmedBy: 9, confirmedAt: NOW } });
    assert.equal(d.state.phase, 'completed'); assert.deepEqual(statuses(d.state), Array(8).fill('completed'));
    assert.deepEqual(getProgress(d.state).amounts, { deposit: '200000.00', balance: '230000.00', collected: '430000.00', total: '430000.00', remaining: '0.00' });
    assert.equal(d.state.receipts.length, 2); assert.equal(d.state.order.id, '500');
});
test('selecting AI sample completes only selection, never shop approval or a quotation', () => {
    const d = withSelection(); const p = getProgress(d.state);
    assert.equal(d.state.phase, 'shop_review'); assert.equal(d.state.shopDecision, null); assert.equal(d.state.quotes.length, 0);
    assert.equal(p.steps[1].status, 'completed'); assert.equal(p.steps[2].status, 'waiting');
});
test('customer cannot approve a sample, quote, confirm money, manufacture, ship or complete', () => {
    for (const type of ['SHOP_APPROVE_SAMPLE','SEND_QUOTATION','CONFIRM_DEPOSIT','START_PRODUCTION','FINISH_PRODUCT','CONFIRM_BALANCE','SHIP_ORDER','COMPLETE_ORDER']) {
        const d = withSelection(); rejects(() => d.step(type, {}, {}, owner), 'FORBIDDEN');
    }
});
test('admin cannot choose or accept on behalf of customer; only system records generation and order creation', () => {
    for (const type of ['SELECT_SAMPLE','ACCEPT_QUOTATION','REQUEST_ADJUSTMENT','AI_SAMPLES_READY','CREATE_ORDER']) {
        const d = withSamples(); rejects(() => d.step(type, {}, {}, admin), 'FORBIDDEN');
    }
});
test('another customer and a forged role inside event payload cannot act on the request', () => {
    const d = withSamples(); rejects(() => d.step('SELECT_SAMPLE', { sampleId: 101 }, {}, { id: 8, role: 'customer' }), 'FORBIDDEN');
    rejects(() => d.step('SHOP_APPROVE_SAMPLE', { sampleId: 101, actor: admin, role: 'admin' }, {}, owner), 'FORBIDDEN');
});
test('AI readiness requires exactly three distinct options, correct request and actual backend batch evidence', () => {
    const d = driver(); d.step('SUBMIT_REQUEST');
    for (const bad of [undefined, { ...batch(), requestId: 2 }, { ...batch(), origin: 'manual' },
        { ...batch(), options: batch().options.slice(0, 2) }, { ...batch(), options: [...batch().options, batch().options[0]] },
        { ...batch(), options: [batch().options[0], batch().options[0], batch().options[2]] },
        { ...batch(), options: batch().options.map(option => ({ ...option, imageUrl: '' })) }]) {
        assert.throws(() => d.step('AI_SAMPLES_READY', {}, { batch: bad }));
    }
    rejects(() => d.step('SELECT_SAMPLE', { sampleId: 101 }), 'OUT_OF_ORDER');
    d.step('AI_GENERATION_STARTED'); d.step('AI_FAILED', { reason: 'Provider unavailable (test fixture)' });
    assert.equal(d.state.phase, 'awaiting_samples'); assert.equal(getProgress(d.state).steps[1].status, 'waiting');
});
test('shop rejection is distinct from terminal rejection and requires re-selection or revision', () => {
    const d = withSelection(); d.step('SHOP_REJECT_SAMPLE', { sampleId: 101, reason: 'Mẫu khó sản xuất' });
    const p = getProgress(d.state); assert.equal(p.overallStatus, 'rejected'); assert.equal(p.terminal, false); assert.equal(p.steps[2].status, 'rejected');
    rejects(() => d.step('SEND_QUOTATION', { quoteId: 300, sampleId: 101 }), 'OUT_OF_ORDER');
    d.step('SELECT_SAMPLE', { sampleId: 102 }); assert.equal(d.state.shopDecision, null); assert.equal(d.state.phase, 'shop_review');
    d.step('SHOP_APPROVE_SAMPLE', { sampleId: 102 }); assert.equal(d.state.shopDecision.sampleId, '102');
});
test('shop can request correction; new generated batch and choice invalidate previous shop approval', () => {
    const d = withSelection(); d.step('SHOP_REQUEST_REVISION', { sampleId: 101, reason: 'Điều chỉnh kích thước' });
    assert.equal(statuses(d.state)[1], 'waiting'); d.step('REQUEST_ADJUSTMENT', { reason: 'Khách chọn đổi màu' });
    d.step('AI_SAMPLES_READY', {}, { batch: batch(11, 201) }); rejects(() => d.step('SELECT_SAMPLE', { sampleId: 101 }), 'SAMPLE_NOT_IN_CURRENT_BATCH');
    d.step('SELECT_SAMPLE', { sampleId: 201 }); assert.equal(d.state.shopDecision, null); assert.equal(d.state.batches.length, 2);
    rejects(() => d.step('SHOP_APPROVE_SAMPLE', { sampleId: 101 }), 'STALE_SAMPLE');
    d.step('SHOP_APPROVE_SAMPLE', { sampleId: 201 }); assert.equal(d.state.shopDecision.sampleId, '201');
    assert.ok(d.state.history.some(event => event.type === 'SHOP_REQUEST_REVISION' && event.sampleId === '101'));
});
test('quotation cannot precede shop approval and must bind the approved sample', () => {
    const d = withSelection(); rejects(() => d.step('SEND_QUOTATION', { sampleId: 101, quoteId: 300 }), 'OUT_OF_ORDER');
    d.step('SHOP_APPROVE_SAMPLE', { sampleId: 101 }); rejects(() => d.step('SEND_QUOTATION', { sampleId: 102, quoteId: 300 }), 'STALE_SAMPLE');
});
test('a sent quotation is waiting for acceptance; acceptance alone is still not an order or payment', () => {
    const d = withQuote(); assert.equal(statuses(d.state)[3], 'waiting'); assert.equal(d.state.order, null);
    rejects(() => d.step('CREATE_ORDER', {}, { order: {} }), 'OUT_OF_ORDER');
    d.step('ACCEPT_QUOTATION', { quoteId: 300 }); assert.equal(statuses(d.state)[3], 'processing'); assert.equal(d.state.order, null); assert.equal(d.state.receipts.length, 0);
});
test('revision before acceptance keeps quotation history and requires fresh choice, approval and quote', () => {
    const d = withQuote(); d.step('REQUEST_ADJUSTMENT', { reason: 'Thay đổi mẫu trước khi đồng ý giá' });
    assert.equal(d.state.quotes[0].status, 'superseded'); assert.equal(d.state.quoteId, null); assert.equal(d.state.selection, null);
    rejects(() => d.step('ACCEPT_QUOTATION', { quoteId: 300 }), 'OUT_OF_ORDER');
    d.step('AI_SAMPLES_READY', {}, { batch: batch(11, 201) }); d.step('SELECT_SAMPLE', { sampleId: 201 });
    rejects(() => d.step('SEND_QUOTATION', { quoteId: 301, sampleId: 201 }), 'OUT_OF_ORDER');
});
test('rejecting a quote terminates this request and never creates an order', () => {
    const d = withQuote(); d.step('REJECT_QUOTATION', { quoteId: 300, reason: 'Không đồng ý giá' });
    assert.equal(d.state.phase, 'rejected'); assert.equal(getProgress(d.state).terminal, true); assert.equal(statuses(d.state)[3], 'rejected');
    rejects(() => d.step('CREATE_ORDER', {}, { order: {} }), 'TERMINAL_STATE'); assert.equal(d.state.order, null);
});
test('order evidence must match request, owner, accepted quote, amounts and pending status', () => {
    for (const patch of [{ requestId: 2 }, { customerId: 8 }, { quoteId: 301 }, { total: '1.00' }, { status: 'cancelled' }]) {
        const d = withAcceptedQuote(); rejects(() => d.step('CREATE_ORDER', {}, { order: { id: 500, requestId: 1, customerId: 7, quoteId: 300, status: 'pending', subtotal: '400000.00', shippingFee: '30000.00', total: '430000.00', ...patch } }), 'INVALID_ORDER');
    }
});
test('only one order is admitted; replay with stale revision or another order cannot create a second', () => {
    const d = withOrder(); rejects(() => d.step('CREATE_ORDER', {}, { order: { id: 501 } }), 'DUPLICATE_ORDER');
    rejects(() => transition(d.state, { type: 'CREATE_ORDER', expectedRevision: d.state.revision - 1 }, { actor: system, at: NOW }), 'STALE_REVISION');
    assert.equal(d.state.order.id, '500');
});
test('deposit is 50 percent of products and balance includes all shipping, including existing odd-VND rounding', () => {
    const normal = withOrder(); assert.equal(normal.state.order.deposit, '200000.00'); assert.equal(normal.state.order.balance, '230000.00');
    const odd = withOrder({ unitPrice: '49001.00', quantity: 1, shippingFee: '15000.00' });
    assert.equal(odd.state.order.deposit, '24501.00'); assert.equal(odd.state.order.balance, '39500.00'); assert.equal(odd.state.order.total, '64001.00');
});
test('creating an order, showing QR or a loose paid flag does not confirm deposit', () => {
    const d = withOrder(); const s = { ...d.state, payment_status: 'deposit_paid', qrShown: true, paid: true };
    assert.equal(getProgress(s).amounts.collected, '0.00'); assert.equal(statuses(s)[4], 'waiting');
    rejects(() => transition(s, { type: 'START_PRODUCTION', expectedRevision: s.revision }, { actor: admin, at: NOW }), 'DEPOSIT_REQUIRED');
    rejects(() => d.step('CONFIRM_DEPOSIT', { paid: true, amount: '200000.00' }), 'INVALID_RECEIPT');
});
test('pending/failed, wrong-stage/order/admin/amount or future receipts are not money received', () => {
    for (const patch of [{ status: 'pending' }, { status: 'failed' }, { orderId: 501 }, { stage: 'balance' }, { confirmedBy: 8 }, { amount: '215000.00' }, { confirmedAt: '2027-01-01T00:00:00Z' }]) {
        const d = withOrder(); rejects(() => d.step('CONFIRM_DEPOSIT', {}, { receipt: receipt(d, 'deposit', patch) }), 'INVALID_RECEIPT'); assert.equal(d.state.receipts.length, 0);
    }
});
test('receipt timestamps cannot precede the order; repeat deposit never becomes balance', () => {
    const d = withOrder(); rejects(() => d.step('CONFIRM_DEPOSIT', {}, { receipt: receipt(d, 'deposit', { confirmedAt: '2025-01-01T00:00:00Z' }) }), 'INVALID_RECEIPT_TIME');
    d.step('CONFIRM_DEPOSIT', {}, { receipt: receipt(d) }); rejects(() => d.step('CONFIRM_DEPOSIT', {}, { receipt: receipt(d) }), 'OUT_OF_ORDER');
    assert.equal(d.state.receipts.length, 1); assert.equal(getProgress(d.state).amounts.collected, '200000.00');
});
test('production starts only after confirmed deposit, and finish requires production start', () => {
    const d = withOrder(); rejects(() => d.step('START_PRODUCTION'), 'DEPOSIT_REQUIRED'); rejects(() => d.step('FINISH_PRODUCT'), 'OUT_OF_ORDER');
    d.step('CONFIRM_DEPOSIT', {}, { receipt: receipt(d) }); assert.equal(statuses(d.state)[5], 'waiting');
    d.step('START_PRODUCTION'); assert.equal(statuses(d.state)[5], 'processing'); d.step('FINISH_PRODUCT'); assert.equal(statuses(d.state)[5], 'completed');
});
test('balance is not confirmed before production finishes and must be exact including shipping', () => {
    const d = withDeposit(); rejects(() => d.step('CONFIRM_BALANCE', {}, { receipt: receipt(d, 'balance') }), 'OUT_OF_ORDER');
    d.step('START_PRODUCTION'); d.step('FINISH_PRODUCT');
    rejects(() => d.step('CONFIRM_BALANCE', {}, { receipt: receipt(d, 'balance', { amount: '200000.00' }) }), 'INVALID_RECEIPT');
    rejects(() => d.step('CONFIRM_BALANCE', {}, { receipt: receipt(d, 'balance', { id: 600 }) }), 'DUPLICATE_RECEIPT');
    d.step('CONFIRM_BALANCE', {}, { receipt: receipt(d, 'balance') }); assert.equal(getProgress(d.state).amounts.collected, '430000.00');
    rejects(() => d.step('CONFIRM_BALANCE', {}, { receipt: receipt(d, 'balance') }), 'OUT_OF_ORDER');
});
test('shipping needs full paid balance and completion needs backend delivery evidence', () => {
    const d = withFinishedProduct(); rejects(() => d.step('SHIP_ORDER'), 'FULL_PAYMENT_REQUIRED');
    d.step('CONFIRM_BALANCE', {}, { receipt: receipt(d, 'balance') }); rejects(() => d.step('COMPLETE_ORDER'), 'OUT_OF_ORDER');
    d.step('SHIP_ORDER'); rejects(() => d.step('COMPLETE_ORDER'), 'DELIVERY_REQUIRED');
    rejects(() => d.step('COMPLETE_ORDER', {}, { delivery: { status: 'delivered', orderId: 501, confirmedBy: 9, confirmedAt: NOW } }), 'DELIVERY_REQUIRED');
});
test('owner or admin may cancel before order; later cancellation requires separate controlled process and never refunds', () => {
    for (const actor of [owner, admin]) {
        const d = withSelection(); d.step('CANCEL_REQUEST', { reason: 'Không tiếp tục' }, {}, actor);
        const p = getProgress(d.state); assert.equal(p.overallStatus, 'cancelled'); assert.equal(p.steps[2].status, 'cancelled'); assert.equal(p.steps[0].status, 'completed');
        rejects(() => d.step('SELECT_SAMPLE', { sampleId: 102 }), 'TERMINAL_STATE');
    }
    const d = withDeposit(); const before = structuredClone(d.state); rejects(() => d.step('CANCEL_REQUEST', { reason: 'Yêu cầu hủy sau cọc' }), 'CONTROLLED_CANCELLATION_REQUIRED'); assert.deepEqual(d.state, before);
});
test('legacy status strings do not imply AI selection, shop approval, quote consent or any payment receipt', () => {
    for (const status of ['accepted','design_approved','quotation_confirmed','converted_to_order']) {
        const old = { status, payment_status: 'paid', payment: { status: 'paid', amount: 400000 } }; const before = structuredClone(old);
        const p = getProgress(old); assert.equal(p.mode, 'legacy'); assert.equal(p.requiresReview, true); assert.equal(p.steps.length, 8); assert.ok(p.steps.every(step => step.status === 'unknown'));
        rejects(() => transition(old, { type: 'START_PRODUCTION', expectedRevision: 0 }, { actor: admin, at: NOW }), 'LEGACY_REVIEW_REQUIRED'); assert.deepEqual(old, before);
    }
    assert.equal(getProgress({ status: 'cancelled' }).overallStatus, 'cancelled');
    assert.equal(getProgress({ status: 'rejected' }).overallStatus, 'rejected');
});
test('incomplete or contradictory v2 facts are flagged for review rather than converted into progress', () => {
    const noDeposit = structuredClone(withOrder().state); noDeposit.phase = 'producing'; noDeposit.production.startedAt = NOW;
    const missingApproval = structuredClone(withQuote().state); missingApproval.shopDecision = null;
    const fakePhase = structuredClone(withSamples().state); fakePhase.phase = 'completed';
    const overpaid = structuredClone(withDeposit().state); overpaid.receipts[0].amount = '430001.00';
    for (const state of [noDeposit, missingApproval, fakePhase, overpaid]) {
        const p = getProgress(state); assert.equal(p.requiresReview, true); assert.ok(p.steps.every(step => step.status === 'unknown'));
    }
});
test('progress always has eight fixed steps and separates waiting, processing and completed throughout', () => {
    assert.equal(STEP_LABELS.length, 8); const d = driver(); assert.deepEqual(statuses(d.state), Array(8).fill('waiting'));
    d.step('SUBMIT_REQUEST'); assert.equal(statuses(d.state)[0], 'completed');
    d.step('AI_GENERATION_STARTED'); assert.equal(statuses(d.state)[1], 'processing');
    d.step('AI_SAMPLES_READY', {}, { batch: batch() }); assert.equal(statuses(d.state)[1], 'waiting');
    d.step('SELECT_SAMPLE', { sampleId: 101 }); assert.equal(statuses(d.state)[2], 'waiting');
    d.step('SHOP_APPROVE_SAMPLE', { sampleId: 101 }); assert.equal(statuses(d.state)[2], 'completed');
    d.step('SEND_QUOTATION', { sampleId: 101, quoteId: 300, unitPrice: '200000.00', quantity: 2, shippingFee: '30000.00' }); assert.equal(statuses(d.state)[3], 'waiting');
    d.step('ACCEPT_QUOTATION', { quoteId: 300 }); assert.equal(statuses(d.state)[3], 'processing');
    const later = withOrder(); assert.equal(statuses(later.state)[3], 'completed'); assert.equal(statuses(later.state)[4], 'waiting');
    later.step('CONFIRM_DEPOSIT', {}, { receipt: receipt(later) }); later.step('START_PRODUCTION'); later.step('FINISH_PRODUCT'); assert.equal(statuses(later.state)[6], 'waiting');
    later.step('CONFIRM_BALANCE', {}, { receipt: receipt(later, 'balance') }); assert.equal(statuses(later.state)[7], 'waiting');
    later.step('SHIP_ORDER'); assert.equal(statuses(later.state)[7], 'processing');
});
test('state transition and progress are pure and preserve previous snapshots and external evidence', () => {
    const d = withSamples(); const old = d.state, before = structuredClone(old);
    const next = d.step('SELECT_SAMPLE', { sampleId: 101 }); assert.notEqual(next, old); assert.deepEqual(old, before);
    const snapshot = structuredClone(next); getProgress(next); assert.deepEqual(next, snapshot);
    const proof = receipt(withOrder()); const proofBefore = structuredClone(proof); const ordered = withOrder(); ordered.step('CONFIRM_DEPOSIT', {}, { receipt: proof }); assert.deepEqual(proof, proofBefore);
});
test('unknown events, stale revisions and invalid dates cannot move a valid state', () => {
    const d = withSelection(); const before = structuredClone(d.state);
    rejects(() => d.step('SET_STATUS', { phase: 'completed' }, {}, admin), 'UNKNOWN_EVENT');
    rejects(() => transition(d.state, { type: 'SHOP_APPROVE_SAMPLE', expectedRevision: 0, payload: { sampleId: 101 } }, { actor: admin, at: NOW }), 'STALE_REVISION');
    rejects(() => d.step('SHOP_APPROVE_SAMPLE', { sampleId: 101 }, { at: 'not-a-date' }), 'INVALID_TIME'); assert.deepEqual(d.state, before);
});
test('invalid prices, quantities, mismatched quote IDs and missing reasons fail without progressing', () => {
    for (const patch of [{ unitPrice: '-1' }, { quantity: 0 }, { quantity: 1.5 }, { shippingFee: '-1' }, { unitPrice: '9999999999.99', quantity: 2 }]) {
        const d = withApproval(); assert.throws(() => d.step('SEND_QUOTATION', { quoteId: 300, sampleId: 101, unitPrice: '200000.00', quantity: 2, shippingFee: '30000.00', ...patch }));
    }
    const d = withQuote(); rejects(() => d.step('ACCEPT_QUOTATION', { quoteId: 301 }), 'STALE_QUOTE');
    rejects(() => d.step('REJECT_QUOTATION', { quoteId: 300, reason: '' }), 'REASON_REQUIRED');
});

test('new batches cannot reuse previous batch/sample identities and missing batch links require review', () => {
    const d = withSamples(); d.step('REQUEST_ADJUSTMENT', { reason: 'Tạo lại mẫu theo yêu cầu' });
    rejects(() => d.step('AI_SAMPLES_READY', {}, { batch: batch() }), 'DUPLICATE_BATCH');
    rejects(() => d.step('AI_SAMPLES_READY', {}, { batch: batch(11, 101) }), 'DUPLICATE_SAMPLE');
    const corrupt = structuredClone(withSamples().state); corrupt.currentBatchId = '999';
    assert.equal(getProgress(corrupt).requiresReview, true);
});
test('cancelling during a shop revision leaves the correction step cancelled rather than completed', () => {
    const d = withSelection(); d.step('SHOP_REQUEST_REVISION', { sampleId: 101, reason: 'Cần đơn giản mẫu' });
    d.step('CANCEL_REQUEST', { reason: 'Khách dừng yêu cầu' });
    const p = getProgress(d.state); assert.equal(p.overallStatus, 'cancelled');
    assert.equal(p.steps[1].status, 'cancelled'); assert.equal(p.steps[1].blocked, true); assert.equal(p.steps[0].status, 'completed');
});
test('completed requests are immutable and progression cannot be advanced by late timestamps or arbitrary status fields', () => {
    const d = withBalance(); d.step('SHIP_ORDER'); d.step('COMPLETE_ORDER', {}, { delivery: { status: 'delivered', orderId: 500, confirmedBy: 9, confirmedAt: NOW } });
    const before = structuredClone(d.state); rejects(() => d.step('CANCEL_REQUEST', { reason: 'Không tự hoàn tiền' }), 'TERMINAL_STATE'); assert.deepEqual(d.state, before);
    const other = withSelection(); rejects(() => other.step('SHOP_APPROVE_SAMPLE', { sampleId: 101 }, { at: '2025-01-01T00:00:00Z' }), 'STALE_TIME');
});
