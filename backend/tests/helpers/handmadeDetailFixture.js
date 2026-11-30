// Synthetic SQL rows for the in-memory HTTP harness only. Never imported by runtime.
const machine = require('../../src/services/handmadeStateMachine');
const { POLICY, sqlUtc } = require('../../src/services/handmadeTimestampPolicy');
const { commercial } = require('../../src/services/handmadeQuotationRules');
const { catalog } = require('../../src/services/handmadeDemoCatalog');
function populateDetailFixture(rows, fields, { detailPhase, feedback = true, jsonObjects = false, expiresAt = null }) {
    const owner = { id: 7, role: 'customer' }, admin = { id: 9, role: 'admin' }, worker = { id: 'DEMO_DETAIL_WORKER', role: 'system' };
    const encode = value => jsonObjects ? structuredClone(value) : JSON.stringify(value);
    let state = machine.createState({ requestId: 1, customerId: 7 }), seconds = 0;
    const initializedAt = '2026-10-27T03:00:00.000Z';
    const evidence = { history: [], ai_batches: [], selections: [], shop_decisions: [], adjustments: [], quote_versions: [], quote_acceptances: [] };
    const workflow = { workflow_version: 2, origin: 'new_ai_request', custom_request_id: 1, customer_id: 7,
        initialized_at: initializedAt, timestamp_policy: POLICY, current_batch_id: null, selection_id: null, shop_decision_id: null, quotation_id: null, order_id: null };
    rows.handmade_workflow_events = rows.handmade_workflow_events.filter(e => e.custom_request_id !== 1);
    Object.assign(rows.custom_requests.find(r => r.id === 1), { created_at: sqlUtc(initializedAt) });
    const addFields = (table, names) => { fields[table] = [...new Set([...(fields[table] || []), ...names])]; };
    addFields('handmade_workflows', ['initialized_at']);
    addFields('handmade_workflow_events', ['evidence_json']);
    addFields('handmade_ai_batches', ['provider', 'model', 'is_demo']);
    addFields('handmade_ai_options', ['custom_request_id', 'option_number', 'mime_type', 'is_demo']);
    addFields('quotations', ['note', 'rejection_reason', 'rejected_at']);
    addFields('orders', ['id', 'custom_request_id', 'user_id', 'order_code', 'receiver_name', 'receiver_phone', 'shipping_address', 'subtotal', 'shipping_fee', 'total_amount', 'payment_method', 'payment_status', 'order_status', 'created_at']);
    addFields('order_items', ['id', 'order_id', 'product_id', 'product_name', 'price', 'quantity', 'subtotal']);
    addFields('payments', ['id', 'order_id', 'payment_method', 'amount', 'status', 'paid_at', 'payment_stage', 'confirmed_by']);
    addFields('handmade_proposals', ['quotation_version', 'approval_event_id', 'completion_days', 'confirmed_at', 'revision_note']);
    function advance(type, payload, actor, proof, extra = {}) {
        const at = new Date(Date.parse(initializedAt) + seconds++ * 1000).toISOString();
        state = machine.transition(state, { type, payload, expectedRevision: state.revision }, { actor, at, ...extra });
        const id = 100 + state.revision;
        rows.handmade_workflow_events.push({ id, custom_request_id: 1, customer_id: 7, revision: state.revision,
            event_type: type, actor_kind: actor.role, actor_user_id: actor.role === 'system' ? null : actor.id,
            system_actor_id: actor.role === 'system' ? actor.id : null, recorded_at: sqlUtc(at),
            ai_option_id: payload.sampleId || null, selection_event_id: type.startsWith('SHOP_') ? workflow.selection_id : null,
            evidence_json: encode({ at, payload, proof, ...(type === 'SUBMIT_REQUEST' ? { timestamp_policy: POLICY } : {}) }) });
        return { at, id, event: rows.handmade_workflow_events.at(-1) };
    }
    advance('SUBMIT_REQUEST', {}, owner);
    function publish(batchId) {
        const at = new Date(Date.parse(initializedAt) + seconds * 1000).toISOString();
        const options = catalog.map((c, i) => ({ id: batchId + i + 1, imageUrl: c.imageUrl, title: c.title, description: c.description, source: 'DEMO' }));
        const proof = { batch_id: batchId, custom_request_id: 1, kind: 'image_generation', status: 'ready', recorded_by: worker.id,
            recorded_at: at, is_demo: true, source: 'DEMO', ai_called: false, options };
        advance('AI_SAMPLES_READY', {}, worker, proof, { batch: { id: batchId, requestId: 1, origin: 'ai', status: 'ready', options } });
        evidence.ai_batches.push(proof);
        rows.handmade_ai_batches.push({ id: batchId, custom_request_id: 1, status: 'ready', provider: 'TEST_DEMO', model: 'fixed-v1', is_demo: 1, created_at: sqlUtc(at) });
        rows.handmade_ai_options.push(...options.map((o, i) => ({ id: o.id, batch_id: batchId, custom_request_id: 1, option_number: i + 1,
            image_url: o.imageUrl, mime_type: 'image/svg+xml', is_demo: 1, selected_at: null })));
        workflow.current_batch_id = batchId;
    }
    if (detailPhase !== 'awaiting_samples') {
        if (feedback) {
            publish(10);
            const reason = 'Đổi sang màu tím nhạt';
            const a = advance('REQUEST_ADJUSTMENT', { reason }, owner);
            evidence.adjustments.push({ id: a.id, custom_request_id: 1, customer_id: 7, reason, at: a.at });
            workflow.current_batch_id = null;
        }
        publish(20);
    }
    if (!['awaiting_samples', 'choosing_sample'].includes(detailPhase)) {
        const selected = advance('SELECT_SAMPLE', { sampleId: 21 }, owner);
        rows.handmade_ai_options.find(o => o.id === 21).selected_at = sqlUtc(selected.at);
        workflow.selection_id = selected.id;
        evidence.selections.push({ id: selected.id, custom_request_id: 1, customer_id: 7, batch_id: 20, ai_option_id: 21, selected_at: selected.at });
    }
    if (['shop_approved', 'quote_sent', 'quote_accepted', 'rejected', 'awaiting_deposit', 'awaiting_production', 'awaiting_balance', 'awaiting_shipping'].includes(detailPhase)) {
        const approved = advance('SHOP_APPROVE_SAMPLE', { sampleId: 21 }, admin);
        workflow.shop_decision_id = approved.id;
        evidence.shop_decisions.push({ id: approved.id, custom_request_id: 1, selection_id: workflow.selection_id, ai_option_id: 21, decision: 'approved', confirmed_by: 9, confirmed_at: approved.at });
    }
    if (['sample_rejected', 'shop_revision_requested'].includes(detailPhase)) {
        const decision = detailPhase === 'sample_rejected' ? 'rejected' : 'revision_requested';
        const reason = decision === 'rejected' ? 'Mẫu chưa thể sản xuất' : 'Cần điều chỉnh quai túi';
        const event = advance(decision === 'rejected' ? 'SHOP_REJECT_SAMPLE' : 'SHOP_REQUEST_REVISION', { sampleId: 21, reason }, admin);
        workflow.shop_decision_id = event.id;
        evidence.shop_decisions.push({ id: event.id, custom_request_id: 1, selection_id: workflow.selection_id, ai_option_id: 21,
            decision, reason, confirmed_by: 9, confirmed_at: event.at });
    }
    if (['quote_sent', 'quote_accepted', 'rejected', 'awaiting_deposit', 'awaiting_production', 'awaiting_balance', 'awaiting_shipping'].includes(detailPhase)) {
        const c = commercial({ baseUnitPrice: '100000.10', additionalUnitCost: '5000.20', additionalCostNote: 'Trang trí mỗi sản phẩm', quantity: 2, shippingFee: '30000.40' });
        const sent = advance('SEND_QUOTATION', { quoteId: 50, sampleId: 21, unitPrice: c.unitPrice, quantity: c.quantity, shippingFee: c.shippingFee }, admin);
        const version = { quotation_id: 50, version: 1, custom_request_id: 1, ai_option_id: 21, shop_decision_id: workflow.shop_decision_id,
            sent_at: sent.at, commercial: c, note: 'Báo giá minh họa đã lưu', completion_days: 7, expires_at: expiresAt };
        sent.event.evidence_json = encode({ at: sent.at, payload: {}, proof: version });
        evidence.quote_versions.push(version); workflow.quotation_id = 50;
        rows.quotations.push({ id: 50, custom_request_id: 1, quotation_code: 'READONLY_TEST_50', unit_price: c.unitPrice, quantity: c.quantity,
            shipping_fee: c.shippingFee, total_amount: c.total, note: version.note, status: 'sent', created_by: 9, created_at: sqlUtc(sent.at), confirmed_at: null });
        rows.design_samples.push({ id: 51, custom_request_id: 1, version: 1, image_url: catalog[0].imageUrl, note: 'Stored sample projection', status: 'approved', created_by: 9, created_at: sqlUtc(sent.at) });
        rows.handmade_proposals.push({ id: 52, custom_request_id: 1, quotation_id: 50, quotation_version: 1, design_sample_id: 51, ai_option_id: 21,
            approval_event_id: workflow.shop_decision_id, completion_days: 7, status: 'sent', order_id: null, confirmed_at: null, revision_note: null });
        if (detailPhase !== 'quote_sent') {
            const accepted = detailPhase !== 'rejected';
            const reason = 'Chi phí chưa phù hợp';
            const decision = advance(accepted ? 'ACCEPT_QUOTATION' : 'REJECT_QUOTATION', { quoteId: 50, ...(accepted ? {} : { reason }) }, owner);
            const proof = { quotation_id: 50, version: 1, custom_request_id: 1, customer_id: 7, decision: accepted ? 'accepted' : 'rejected', decided_at: decision.at, ...(accepted ? {} : { reason }) };
            decision.event.evidence_json = encode({ at: decision.at, payload: {}, proof });
            evidence.quote_acceptances.push(proof);
            Object.assign(rows.quotations.find(q => q.id === 50), { status: accepted ? 'confirmed' : 'rejected', confirmed_at: accepted ? sqlUtc(decision.at) : null });
            Object.assign(rows.handmade_proposals.find(p => p.id === 52), { status: accepted ? 'confirmed' : 'superseded', confirmed_at: accepted ? sqlUtc(decision.at) : null, revision_note: accepted ? null : reason });
            if (!accepted) workflow.terminal = { kind: state.terminal.kind, previous_phase: state.terminal.previousPhase, reason: state.terminal.reason, by: state.terminal.by, at: state.terminal.at };
            if (accepted && ['awaiting_deposit', 'awaiting_production', 'awaiting_balance', 'awaiting_shipping'].includes(detailPhase)) {
                const quote = state.quotes.find(q => q.id === state.quoteId);
                const order = { ...quote, id: '60', requestId: '1', customerId: '7', quoteId: '50', status: 'pending' };
                const proof = { orderId: order.id, requestId: '1', customerId: '7', quotationId: '50', sampleId: '21',
                    subtotal: quote.subtotal, shippingFee: quote.shippingFee, total: quote.total, deposit: quote.deposit, balance: quote.balance };
                const created = advance('CREATE_ORDER', {}, worker, proof, { order });
                workflow.order_id = '60';
                rows.orders.push({ id: 60, custom_request_id: 1, user_id: 7, order_code: 'DHTEST000060', receiver_name: 'Test', receiver_phone: '0900000000',
                    shipping_address: 'Test address', subtotal: quote.subtotal, shipping_fee: quote.shippingFee, total_amount: quote.total,
                    payment_method: 'bank_transfer', payment_status: 'unpaid', order_status: 'pending', created_at: sqlUtc(created.at) });
                rows.order_items.push({ id: 60, order_id: 60, product_id: null, product_name: 'Handmade test', price: quote.unitPrice, quantity: quote.quantity, subtotal: quote.subtotal });
                rows.payments.push({ id: 60, order_id: 60, payment_method: 'bank_transfer', amount: quote.deposit, status: 'pending', paid_at: null, payment_stage: 'deposit', confirmed_by: null });
                rows.handmade_proposals.find(p => p.quotation_id === 50).order_id = 60;
                if (['awaiting_production', 'awaiting_balance', 'awaiting_shipping'].includes(detailPhase)) {
                    const depositConfirmedAt = new Date(Date.parse(initializedAt) + seconds * 1000).toISOString();
                    const paidAt = advance('CONFIRM_DEPOSIT', {}, admin, {}, { receipt: { id: 61, orderId: '60', status: 'paid', stage: 'deposit',
                        amount: quote.deposit, confirmedBy: '9', confirmedAt: depositConfirmedAt } });
                    Object.assign(rows.payments[0], { status: 'paid', paid_at: sqlUtc(paidAt.at), confirmed_by: 9 });
                    rows.orders[0].payment_status = 'deposit_paid'; rows.orders[0].order_status = 'confirmed';
                }
                if (['awaiting_balance', 'awaiting_shipping'].includes(detailPhase)) {
                    const started = advance('START_PRODUCTION', {}, admin);
                    const finished = advance('FINISH_PRODUCT', {}, admin);
                    workflow.production = { started_at: sqlUtc(started.at), started_by: '9', finished_at: sqlUtc(finished.at), finished_by: '9' };
                    rows.orders[0].order_status = 'ready';
                    rows.payments.push({ id: 62, order_id: 60, payment_method: 'bank_transfer', amount: quote.balance,
                        status: detailPhase === 'awaiting_shipping' ? 'paid' : 'pending',
                        paid_at: detailPhase === 'awaiting_shipping' ? sqlUtc(new Date(Date.parse(initializedAt) + seconds * 1000).toISOString()) : null,
                        payment_stage: 'balance', confirmed_by: detailPhase === 'awaiting_shipping' ? 9 : null });
                    if (detailPhase === 'awaiting_shipping') {
                        advance('CONFIRM_BALANCE', {}, admin, {}, { receipt: { id: 62, orderId: '60', status: 'paid', stage: 'balance',
                            amount: quote.balance, confirmedBy: '9', confirmedAt: new Date(Date.parse(initializedAt) + seconds * 1000).toISOString() } });
                        rows.orders[0].payment_status = 'paid';
                    }
                }
            }
        }
    }
    workflow.phase = state.phase; workflow.revision = state.revision;
    evidence.history = state.history.map(h => ({ revision: h.revision, type: h.type, actor_id: h.by, actor_role: h.role, at: h.at }));
    Object.assign(rows.handmade_workflows.find(w => w.custom_request_id === 1), { phase: state.phase, revision: state.revision, initialized_at: sqlUtc(initializedAt),
        workflow_json: encode(workflow), evidence_json: encode(evidence), system_principals_json: encode(evidence.ai_batches.length ? [worker] : []) });
}
module.exports = { populateDetailFixture };
