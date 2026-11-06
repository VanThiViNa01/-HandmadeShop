const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const actions = import(pathToFileURL(path.resolve(__dirname, '../../frontend/src/utils/orderActions.js')));
const modes = import(pathToFileURL(path.resolve(__dirname, '../../frontend/src/utils/handmadeMode.js')));
const order = (patch = {}) => ({ order_status: 'pending', custom_request_id: null, payment_status: 'unpaid', payment_method: null,
    payment_schema_ready: true, cancel_request_status: 'none', payments: [], ...patch });
test('UI cancellation matches ordinary unpaid, paid receipts, paid flags and pending cancellation', async () => {
    const { getOrderActions: get } = await actions;
    assert.equal(get(order()).canDirectCancel, true);
    for (const patch of [{ payments: [{ status: 'paid', amount: '0' }] }, { payment_status: 'paid' },
        { payment_status: 'deposit_paid' }, { cancel_request_status: 'pending' }, { order_status: 'confirmed' }]) {
        const result = get(order(patch)); assert.equal(result.canDirectCancel, false); assert.ok(result.cancellationReason);
    }
});
test('UI paid Handmade with empty status can request controlled cancellation even below deposit; no direct cancellation', async () => {
    const { getOrderActions: get } = await actions;
    const result = get(order({ custom_request_id: 14, payment_status: '', payments: [{ status: 'paid', amount: '1' }] }));
    assert.equal(result.canRequestCancel, true); assert.equal(result.canDirectCancel, false);
    for (const state of ['cancelled', 'delivered', 'completed', 'unexpected']) {
        assert.equal(get(order({ custom_request_id: 14, order_status: state, payments: [{ status: 'paid' }] })).canRequestCancel, false);
    }
    assert.equal(get(order({ custom_request_id: 14, payments: [{ status: 'paid' }], cancel_request_status: 'pending' })).canRequestCancel, false);
});
test('UI restricts Handmade to transfer and blocks cancelled, schema-incompatible or inconsistent payment selection', async () => {
    const { getOrderActions: get } = await actions;
    assert.deepEqual(get(order({ custom_request_id: 14 })).paymentMethods, ['bank_transfer']);
    assert.deepEqual(get(order()).paymentMethods, ['cod', 'bank_transfer']);
    assert.equal(get(order()).canSelectPayment, true);
    for (const patch of [{ order_status: 'cancelled' }, { payment_schema_ready: false }, { payment_status: 'paid' }, { payments: [{ status: 'pending' }] }]) {
        const result = get(order(patch)); assert.equal(result.canSelectPayment, false); assert.ok(result.paymentReason);
    }
});
test('existing payment method cannot be selected again and backend reconciliation message is shown', async () => {
    const { getOrderActions: get } = await actions;
    const result = get(order({ payment_method: 'bank_transfer', payment_blocked_reason: 'Cần đối soát' }));
    assert.equal(result.canSelectPayment, false); assert.equal(result.paymentReason, 'Cần đối soát');
});
test('UI only offers product reviews when the order is complete and backend verified full payment', async () => {
    const { canReviewOrder } = await actions;
    assert.equal(canReviewOrder(order({ order_status: 'completed', payment_fully_paid: true })), true);
    for (const patch of [
        { order_status: 'processing', payment_fully_paid: true },
        { order_status: 'completed', payment_fully_paid: false },
        { order_status: 'completed' },
        { order_status: 'cancelled', payment_fully_paid: true },
    ]) assert.equal(canReviewOrder(order(patch)), false);
});
test('Handmade order timeline maps the stored order status and renders cancellation separately', async () => {
    const { getHandmadeOrderProgress, handmadeOrderTimelineSteps } = await actions;
    assert.equal(getHandmadeOrderProgress(order()), null);
    assert.deepEqual(handmadeOrderTimelineSteps.map((step) => step.key), ['pending', 'confirmed', 'processing', 'ready', 'shipping', 'delivered', 'completed']);
    for (const [status, currentIndex] of [['pending', 0], ['confirmed', 1], ['processing', 2], ['ready', 3], ['shipping', 4], ['delivered', 5], ['completed', 6]]) {
        const progress = getHandmadeOrderProgress(order({ custom_request_id: 22, order_status: status }));
        assert.equal(progress.cancelled, false); assert.equal(progress.currentIndex, currentIndex, status);
        assert.equal(progress.steps[currentIndex].isCurrent, true, status);
        assert.ok(progress.steps.slice(0, currentIndex).every((step) => step.isDone), status);
    }
    const cancelled = getHandmadeOrderProgress(order({ custom_request_id: 22, order_status: 'cancelled' }));
    assert.equal(cancelled.cancelled, true); assert.equal(cancelled.steps.length, 0);
});
test('legacy designs, quotes, revisions, confirmed quote and existing orders retain legacy controls after schema activation', async () => {
    const { usesCombinedWorkflow: useNew } = await modes;
    const workflow = { ready: true, proposals: [] };
    for (const status of ['designing', 'waiting_design_approval', 'revision_requested', 'design_approved', 'waiting_quotation', 'quotation_adjustment_requested', 'quotation_confirmed', 'converted_to_order']) {
        assert.equal(useNew({ status }, workflow), false);
    }
    for (const patch of [{ quotation: { id: 1 } }, { quotation_history: [{ id: 1 }] }, { order: { id: 1 } }]) {
        assert.equal(useNew({ status: 'accepted', ...patch }, workflow), false);
    }
    assert.equal(useNew({ status: 'accepted' }, workflow, [{ id: 1 }]), false);
});
test('tables or proposal history never grant V2 UI permissions; explicit backend capabilities are required', async () => {
    const { usesCombinedWorkflow: useNew } = await modes;
    assert.equal(useNew({ status: 'pending' }, { ready: true, proposals: [] }), false);
    assert.equal(useNew({ status: 'pending' }, { ready: false, proposals: [] }), false);
    const request = Object.freeze({ status: 'quotation_confirmed', quotation: Object.freeze({ id: 1 }) });
    assert.equal(useNew(request, { ready: true, proposals: [{ id: 2 }] }), false);
    assert.equal(request.status, 'quotation_confirmed');
    assert.equal(useNew(request, { mode: 'v2', registration_valid: true, feature_enabled: true, ready: true, writes_enabled: true }), true);
    const { permitsLegacyControls } = await modes;
    assert.equal(permitsLegacyControls({ ready: true }), false);
    assert.equal(permitsLegacyControls({ mode: 'legacy', legacy_allowed: true }), true);
    assert.equal(permitsLegacyControls({ mode: 'needs_review', legacy_allowed: false }), false);
});
