// Public READ-ONLY projection. No pool, dotenv, test DB opener or writer imports.
// Reuses the 5D.3-5D.5 evidence checks and exact quotation rules.
const { isDeepStrictEqual } = require('node:util');
const { verifyAssets, asset } = require('./handmadeDemoCatalog');
const { readOfficialQuotation } = require('./handmadeQuotationRules');
const decode = value => typeof value === 'string' ? JSON.parse(value) : value;
const invalid = code => Object.assign(new Error(code), { status: 409, code });
const check = (value, code) => { if (!value) throw invalid(code); };

async function projectHandmadeDetail(db, loaded, { events, now }) {
    const { snapshot, adaptation: { state } } = loaded;
    const requestId = state.request.id;
    const eventProofs = events.map(event => ({ event, envelope: decode(event.evidence_json) }));
    // Metadata has already been checked by readService against adapted history.
    for (const { event, envelope } of eventProofs) {
        check(envelope && typeof envelope === 'object' && !Array.isArray(envelope)
            && envelope.at === state.history.find(h => h.revision === Number(event.revision))?.at, 'DETAIL_AUDIT_MISMATCH');
    }
    let batch = null, options = [];
    if (state.currentBatchId) {
        const required = {
            handmade_ai_batches: ['id', 'custom_request_id', 'status', 'provider', 'model', 'is_demo'],
            handmade_ai_options: ['id', 'batch_id', 'custom_request_id', 'option_number', 'image_url', 'mime_type', 'is_demo', 'selected_at'],
        };
        const [columns] = await db.query("SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('handmade_ai_batches','handmade_ai_options')");
        check(Object.entries(required).every(([table, names]) => names.every(name => columns.some(c => c.TABLE_NAME === table && c.COLUMN_NAME === name))), 'DETAIL_SCHEMA_UNAVAILABLE');
        const [batches] = await db.query('SELECT id, custom_request_id, status, provider, model, is_demo FROM handmade_ai_batches WHERE id = ? AND custom_request_id = ? LIMIT 2', [state.currentBatchId, requestId]);
        const [rows] = await db.query('SELECT id, batch_id, custom_request_id, option_number, image_url, mime_type, is_demo, selected_at FROM handmade_ai_options WHERE custom_request_id = ? AND batch_id = ? ORDER BY option_number', [requestId, state.currentBatchId]);
        const proofs = eventProofs.filter(e => e.event.event_type === 'AI_SAMPLES_READY').map(e => e.envelope.proof).filter(p => p && String(p.batch_id) === state.currentBatchId);
        const storedProof = snapshot.evidence.ai_batches.find(p => String(p.batch_id) === state.currentBatchId);
        check(batches.length === 1 && String(batches[0].id) === state.currentBatchId && String(batches[0].custom_request_id) === requestId
            && batches[0].is_demo === 1 && batches[0].provider === 'TEST_DEMO' && batches[0].status === 'ready'
            && rows.length === 3 && proofs.length === 1 && proofs[0].source === 'DEMO'
            && proofs[0].ai_called === false && isDeepStrictEqual(proofs[0], storedProof), 'SAMPLE_AUDIT_MISMATCH');
        const catalog = verifyAssets();
        const current = state.batches.find(b => b.id === state.currentBatchId);
        check(current && proofs[0].options?.length === 3 && new Set(rows.map(r => String(r.id))).size === 3
            && new Set(rows.map(r => Number(r.option_number))).size === 3
            && rows.every(r => [1, 2, 3].includes(Number(r.option_number))), 'SAMPLE_AUDIT_MISMATCH');
        options = rows.map(row => {
            const proof = proofs[0].options.find(p => String(p.id) === String(row.id));
            const controlled = catalog.find(c => c.imageUrl === row.image_url);
            const adapted = current.options.find(o => o.id === String(row.id));
            check(String(row.custom_request_id) === requestId && String(row.batch_id) === state.currentBatchId
                && row.is_demo === 1 && row.mime_type === 'image/svg+xml' && proof?.source === 'DEMO'
                && proof.imageUrl === row.image_url && adapted?.imageUrl === row.image_url && controlled
                && typeof proof.title === 'string' && typeof proof.description === 'string', 'SAMPLE_AUDIT_MISMATCH');
            // These exact controlled illustrations are stored as DEMO references. Embed
            // verified content so the live UI never calls the isolated test asset router.
            return { id: String(row.id), batchId: state.currentBatchId, title: proof.title, description: proof.description,
                imageUrl: 'data:image/svg+xml;base64,' + Buffer.from(asset(controlled.name).content).toString('base64'),
                source: 'DEMO', status: state.selection?.sampleId === String(row.id) ? 'selected' : state.selection ? 'not_selected' : 'available' };
        });
        batch = { id: state.currentBatchId, status: 'ready', source: 'DEMO', aiCalled: false };
    }
    const adjustments = snapshot.evidence.adjustments || [];
    const adjustmentEvents = eventProofs.filter(e => e.event.event_type === 'REQUEST_ADJUSTMENT');
    check(Array.isArray(adjustments) && adjustments.length === adjustmentEvents.length
        && new Set(adjustments.map(a => String(a.id))).size === adjustments.length, 'ADJUSTMENT_AUDIT_MISMATCH');
    for (const adjustment of adjustments) {
        const found = adjustmentEvents.find(e => String(e.event.id) === String(adjustment.id));
        check(found && String(adjustment.custom_request_id) === requestId
            && String(adjustment.customer_id) === state.request.customerId
            && String(found.event.actor_user_id) === state.request.customerId
            && found.envelope.payload?.reason === adjustment.reason && found.envelope.at === adjustment.at
            && typeof adjustment.reason === 'string' && adjustment.reason.trim().length > 0, 'ADJUSTMENT_AUDIT_MISMATCH');
    }
    const quote = await readOfficialQuotation(db, loaded, now);
    const quotation = quote ? Object.fromEntries([
        'id', 'version', 'sampleId', 'baseUnitPrice', 'additionalUnitCost', 'additionalCostNote', 'unitPrice',
        'quantity', 'additionalCostTotal', 'subtotal', 'shippingFee', 'total', 'note', 'completionDays',
        'expiresAt', 'expired', 'status', 'sentAt', 'decidedAt',
    ].map(key => [key, quote[key]])) : null;
    if (quotation) {
        const decision = snapshot.evidence.quote_acceptances.find(a => String(a.quotation_id) === quote.id);
        quotation.rejectionReason = quote.status === 'rejected' ? decision.reason : null;
    }
    const shopDecision = state.shopDecision ? { decision: state.shopDecision.decision, sampleId: state.shopDecision.sampleId,
        at: state.shopDecision.at, reason: state.shopDecision.reason || null } : null;
    let order = null;
    if (state.order) {
        const o = state.order, event = eventProofs.find(e => e.event.event_type === 'CREATE_ORDER');
        const proof = event?.envelope.proof;
        check(proof && proof.orderId === o.id && proof.requestId === requestId && proof.customerId === state.request.customerId
            && proof.quotationId === state.quoteId && proof.sampleId === state.selection.sampleId
            && ['subtotal','shippingFee','total','deposit','balance'].every(k => proof[k] === o[k]), 'ORDER_AUDIT_MISMATCH');
        const row = snapshot.tables.orders.find(r => String(r.id) === o.id);
        const amounts = require('./handmadeStateMachine').getProgress(state).amounts;
        check(amounts && amounts.remaining !== undefined, 'PAYMENT_AMOUNT_UNAVAILABLE');
        order = { ...o, orderCode: row.order_code, status: row.order_status, paymentStatus: row.payment_status, sampleId: state.selection.sampleId,
            collected: amounts.collected, remaining: amounts.remaining };
    }
    return { batch, options, selectedOptionId: state.selection?.sampleId || null,
        shopConfirmed: shopDecision?.decision === 'approved', shopDecision,
        confirmedSample: shopDecision?.decision === 'approved' ? { id: shopDecision.sampleId, confirmedAt: shopDecision.at } : null,
        adjustments: adjustments.map(a => ({ id: String(a.id), reason: a.reason, at: a.at })), quotation, ...(order ? {order} : {}) };
}
module.exports = { projectHandmadeDetail };
