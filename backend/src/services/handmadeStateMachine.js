/**
 * Handmade v2 domain model, NOT wired to any live API, database, AI or UI.
 * All inputs are normalized backend records. In a future adapter, actor, time,
 * AI batches, orders, receipts and delivery proofs MUST come from server-side
 * authentication/transactions, never directly from a request body.
 * This pure reducer validates decisions; it does not persist/collect money.
 * expectedRevision still needs a database lock/CAS when integrating concurrency.
 */
const VERSION = 2;
const STEP_LABELS = Object.freeze(['Đã gửi yêu cầu', 'Tạo và chọn mẫu', 'Shop xác nhận mẫu',
    'Báo giá và đặt hàng', 'Đặt cọc 50%', 'Đang sản xuất', 'Thanh toán còn lại', 'Giao hàng và hoàn tất']);
const PHASES = Object.freeze(['draft', 'awaiting_samples', 'generating_samples', 'choosing_sample',
    'shop_review', 'sample_rejected', 'shop_revision_requested', 'shop_approved', 'quote_sent',
    'quote_accepted', 'awaiting_deposit', 'awaiting_production', 'producing', 'awaiting_balance',
    'awaiting_shipping', 'shipping', 'completed', 'rejected', 'cancelled']);
const EVENT_ROLES = Object.freeze({
    SUBMIT_REQUEST: 'customer', AI_GENERATION_STARTED: 'system', AI_SAMPLES_READY: 'system', AI_FAILED: 'system',
    SELECT_SAMPLE: 'customer', REQUEST_ADJUSTMENT: 'customer', SHOP_APPROVE_SAMPLE: 'admin',
    SHOP_REJECT_SAMPLE: 'admin', SHOP_REQUEST_REVISION: 'admin', SEND_QUOTATION: 'admin',
    ACCEPT_QUOTATION: 'customer', REJECT_QUOTATION: 'customer', CREATE_ORDER: 'system',
    CONFIRM_DEPOSIT: 'admin', START_PRODUCTION: 'admin', FINISH_PRODUCT: 'admin',
    CONFIRM_BALANCE: 'admin', SHIP_ORDER: 'admin', COMPLETE_ORDER: 'admin', CANCEL_REQUEST: 'customer|admin',
});
const fail = (code, message = code) => Object.assign(new Error(message), { code });
const requireFact = (condition, code) => { if (!condition) throw fail(code); };
const id = value => {
    requireFact((typeof value === 'string' || typeof value === 'number') && /^[1-9][0-9]*$/.test(String(value))
        && (typeof value !== 'number' || Number.isSafeInteger(value)), 'INVALID_ID');
    return String(value);
};
const time = value => {
    requireFact(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)), 'INVALID_TIME');
    return new Date(value).toISOString();
};
const money = value => {
    requireFact(['string','number'].includes(typeof value) && /^\d{1,10}(\.\d{1,2})?$/.test(String(value)), 'INVALID_MONEY');
    const [whole, fraction = ''] = String(value).split('.');
    const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    requireFact(amount <= 999999999999n, 'INVALID_MONEY');
    return amount;
};
const decimal = amount => (amount / 100n) + '.' + String(amount % 100n).padStart(2, '0');
const reason = value => {
    requireFact(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 2000, 'REASON_REQUIRED');
    return value.trim();
};
function price({ unitPrice, quantity, shippingFee }) {
    const unit = money(unitPrice), shipping = money(shippingFee);
    requireFact(unit > 0n && Number.isInteger(quantity) && quantity > 0 && quantity <= 10000, 'INVALID_PRICE');
    const subtotal = unit * BigInt(quantity), total = subtotal + shipping;
    // Preserve the existing whole-VND rounding rule; shipping is never part of the deposit.
    const deposit = ((subtotal + 100n) / 200n) * 100n;
    requireFact(total <= 999999999999n && deposit > 0n && deposit <= total, 'INVALID_PRICE');
    return { unitPrice: decimal(unit), quantity, subtotal: decimal(subtotal), shippingFee: decimal(shipping),
        total: decimal(total), deposit: decimal(deposit), balance: decimal(total - deposit) };
}
function createState({ requestId, customerId }) {
    return { workflowVersion: VERSION, revision: 0, phase: 'draft', request: { id: id(requestId), customerId: id(customerId), submittedAt: null },
        batches: [], currentBatchId: null, selection: null, shopDecision: null, quotes: [], quoteId: null,
        order: null, receipts: [], production: { startedAt: null, finishedAt: null },
        delivery: { shippedAt: null, completedAt: null }, terminal: null, history: [] };
}
function currentQuote(state) { return state.quotes.find(quote => quote.id === state.quoteId) || null; }
function facts(state) {
    requireFact(state?.workflowVersion === VERSION, 'LEGACY_REVIEW_REQUIRED');
    requireFact(PHASES.includes(state.phase) && Number.isSafeInteger(state.revision) && state.revision >= 0, 'INVALID_STATE');
    id(state.request?.id); id(state.request?.customerId);
    requireFact(Array.isArray(state.batches) && Array.isArray(state.quotes) && Array.isArray(state.receipts)
        && Array.isArray(state.history) && state.production && state.delivery, 'INVALID_STATE');
    const submitted = Boolean(state.request.submittedAt);
    if (submitted) time(state.request.submittedAt);
    requireFact(submitted || ['draft','cancelled'].includes(state.phase), 'INCOMPLETE_EVIDENCE');
    const batch = state.batches.find(batch => batch.id === state.currentBatchId);
    requireFact(state.currentBatchId === null || Boolean(batch), 'INVALID_AI_BATCH');
    if (batch) {
        requireFact(batch.origin === 'ai' && batch.status === 'ready' && batch.requestId === state.request.id && Array.isArray(batch.options) && batch.options.length === 3
            && new Set(batch.options.map(option => id(option.id))).size === 3, 'INVALID_AI_BATCH');
        requireFact(batch.options.every(option => typeof option.imageUrl === 'string' && option.imageUrl.trim()), 'INVALID_AI_BATCH');
    }
    const selected = Boolean(state.selection);
    if (selected) requireFact(submitted && batch && state.selection.batchId === batch.id
        && state.selection.by === state.request.customerId && state.selection.role === 'customer' && batch.options.some(option => option.id === state.selection.sampleId), 'INVALID_SELECTION');
    const approved = state.shopDecision?.decision === 'approved';
    if (state.shopDecision) {
        id(state.shopDecision.by); time(state.shopDecision.at);
        requireFact(selected && state.shopDecision.role === 'admin' && state.shopDecision.sampleId === state.selection.sampleId
            && ['approved','rejected','revision_requested'].includes(state.shopDecision.decision), 'INVALID_SHOP_DECISION');
    }
    const quote = currentQuote(state);
    requireFact(state.quoteId === null || Boolean(quote), 'INVALID_QUOTE');
    if (quote) {
        const calculated = price(quote);
        requireFact(approved && quote.sentRole === 'admin' && quote.sampleId === state.selection.sampleId && ['sent','accepted','rejected'].includes(quote.status), 'INVALID_QUOTE');
        requireFact(['subtotal','total','deposit','balance'].every(field => quote[field] === calculated[field]), 'INVALID_QUOTE');
        if (quote.status === 'accepted') requireFact(quote.acceptedBy === state.request.customerId && Boolean(quote.acceptedAt), 'INVALID_QUOTE');
    }
    const ordered = Boolean(state.order);
    if (ordered) {
        id(state.order.id);
        requireFact(quote?.status === 'accepted' && state.order.quoteId === quote.id
            && state.order.customerId === state.request.customerId && state.order.requestId === state.request.id
            && ['subtotal','shippingFee','total','deposit','balance'].every(field => state.order[field] === quote[field]), 'INVALID_ORDER');
    }
    const stages = new Set(), receiptIds = new Set();
    for (const receipt of state.receipts) {
        requireFact(ordered && ['deposit','balance'].includes(receipt.stage) && !stages.has(receipt.stage)
            && !receiptIds.has(id(receipt.id)) && receipt.orderId === state.order.id && receipt.status === 'paid'
            && receipt.confirmedRole === 'admin', 'INVALID_RECEIPT');
        id(receipt.confirmedBy); time(receipt.confirmedAt);
        requireFact(money(receipt.amount) === money(state.order[receipt.stage]), 'INVALID_RECEIPT');
        stages.add(receipt.stage); receiptIds.add(receipt.id);
    }
    const deposit = stages.has('deposit'), balance = stages.has('balance');
    const started = Boolean(state.production.startedAt), finished = Boolean(state.production.finishedAt);
    const shipped = Boolean(state.delivery.shippedAt), complete = Boolean(state.delivery.completedAt);
    requireFact(!started || deposit, 'DEPOSIT_REQUIRED');
    requireFact(!finished || started, 'PRODUCTION_REQUIRED');
    requireFact(!balance || (deposit && finished), 'PRODUCT_NOT_FINISHED');
    requireFact(!shipped || balance, 'FULL_PAYMENT_REQUIRED');
    requireFact(!complete || shipped, 'DELIVERY_REQUIRED');
    const after = (later, earlier) => Date.parse(time(later)) >= Date.parse(time(earlier));
    if (quote) { time(quote.sentAt); if (quote.status === 'accepted') requireFact(after(quote.acceptedAt, quote.sentAt), 'INVALID_QUOTE_TIME'); }
    if (ordered) requireFact(after(state.order.createdAt, quote.acceptedAt), 'INVALID_ORDER_TIME');
    const depositReceipt = state.receipts.find(receipt => receipt.stage === 'deposit');
    const balanceReceipt = state.receipts.find(receipt => receipt.stage === 'balance');
    if (deposit) requireFact(after(depositReceipt.confirmedAt, state.order.createdAt), 'INVALID_RECEIPT_TIME');
    if (started) requireFact(after(state.production.startedAt, depositReceipt.confirmedAt), 'INVALID_PRODUCTION_TIME');
    if (finished) requireFact(after(state.production.finishedAt, state.production.startedAt), 'INVALID_PRODUCTION_TIME');
    if (balance) requireFact(after(balanceReceipt.confirmedAt, state.production.finishedAt), 'INVALID_RECEIPT_TIME');
    if (shipped) requireFact(after(state.delivery.shippedAt, balanceReceipt.confirmedAt), 'INVALID_DELIVERY_TIME');
    if (complete) requireFact(after(state.delivery.completedAt, state.delivery.shippedAt), 'INVALID_DELIVERY_TIME');
    requireFact(Boolean(state.terminal) === ['cancelled','rejected'].includes(state.phase), 'INVALID_TERMINAL');
    if (state.terminal) {
        requireFact(!ordered && state.terminal.kind === state.phase && PHASES.includes(state.terminal.previousPhase)
            && !['completed','rejected','cancelled'].includes(state.terminal.previousPhase), 'INVALID_TERMINAL');
        time(state.terminal.at);
    }
    const prerequisite = {
        draft: !submitted && !batch && !selected && !quote && !ordered,
        awaiting_samples: submitted && !batch && !selected && !quote && !ordered,
        generating_samples: submitted && !batch && !selected && !quote && !ordered,
        choosing_sample: Boolean(batch) && !selected && !quote && !ordered,
        shop_review: selected && !state.shopDecision && !quote && !ordered, sample_rejected: state.shopDecision?.decision === 'rejected' && !quote && !ordered,
        shop_revision_requested: state.shopDecision?.decision === 'revision_requested' && !quote && !ordered, shop_approved: approved && !quote && !ordered,
        quote_sent: quote?.status === 'sent' && !ordered, quote_accepted: quote?.status === 'accepted' && !ordered,
        awaiting_deposit: ordered && !deposit && !started && !balance, awaiting_production: deposit && !started, producing: started && !finished,
        awaiting_balance: finished && !balance, awaiting_shipping: balance && !shipped, shipping: shipped && !complete, completed: complete,
        rejected: state.terminal?.kind === 'rejected', cancelled: state.terminal?.kind === 'cancelled',
    };
    requireFact(prerequisite[state.phase], 'INCOMPLETE_EVIDENCE');
    return { submitted, selected, approved, quote, ordered, deposit, balance, started, finished, shipped, complete };
}
function transition(state, event, context) {
    facts(state);
    requireFact(event && Object.hasOwn(EVENT_ROLES, event.type), 'UNKNOWN_EVENT');
    requireFact(event.expectedRevision === state.revision, 'STALE_REVISION');
    const actor = context?.actor;
    requireFact(actor && EVENT_ROLES[event.type].split('|').includes(actor.role), 'FORBIDDEN');
    const actorId = actor.role === 'system' ? String(actor.id || '') : id(actor.id);
    requireFact(Boolean(actorId) && (actor.role !== 'customer' || actorId === state.request.customerId), 'FORBIDDEN');
    const at = time(context.at);
    requireFact(!state.history.length || Date.parse(at) >= Date.parse(state.history[state.history.length - 1].at), 'STALE_TIME');
    requireFact(!['completed','cancelled','rejected'].includes(state.phase), 'TERMINAL_STATE');
    const next = structuredClone(state), payload = event.payload || {};
    const inPhase = (...allowed) => requireFact(allowed.includes(state.phase), 'OUT_OF_ORDER');
    const requireCurrentSample = () => requireFact(id(payload.sampleId) === state.selection?.sampleId, 'STALE_SAMPLE');
    const requireCurrentQuote = () => requireFact(id(payload.quoteId) === state.quoteId, 'STALE_QUOTE');
    switch (event.type) {
        case 'SUBMIT_REQUEST':
            inPhase('draft'); next.request.submittedAt = at; next.phase = 'awaiting_samples'; break;
        case 'AI_GENERATION_STARTED':
            inPhase('awaiting_samples'); next.phase = 'generating_samples'; break;
        case 'AI_SAMPLES_READY': {
            inPhase('awaiting_samples','generating_samples');
            const batch = context.batch;
            requireFact(batch?.origin === 'ai' && batch.status === 'ready' && id(batch.requestId) === state.request.id
                && Array.isArray(batch.options) && batch.options.length === 3, 'INVALID_AI_BATCH');
            const batchId = id(batch.id);
            requireFact(!state.batches.some(item => item.id === batchId), 'DUPLICATE_BATCH');
            const oldSampleIds = new Set(state.batches.flatMap(item => item.options.map(option => option.id)));
            requireFact(batch.options.every(option => !oldSampleIds.has(id(option.id))), 'DUPLICATE_SAMPLE');
            next.batches.push({ id: batchId, requestId: state.request.id, origin: 'ai', status: 'ready', options: batch.options.map(option => ({ id: id(option.id), imageUrl: option.imageUrl })) });
            next.currentBatchId = batchId; next.phase = 'choosing_sample'; break;
        }
        case 'AI_FAILED':
            inPhase('generating_samples'); reason(payload.reason); next.phase = 'awaiting_samples'; break;
        case 'SELECT_SAMPLE': {
            inPhase('choosing_sample','shop_review','sample_rejected','shop_revision_requested');
            const batch = state.batches.find(batch => batch.id === state.currentBatchId), sampleId = id(payload.sampleId);
            requireFact(batch.options.some(option => option.id === sampleId), 'SAMPLE_NOT_IN_CURRENT_BATCH');
            next.selection = { sampleId, batchId: batch.id, by: actorId, role: 'customer', at };
            next.shopDecision = null; next.phase = 'shop_review'; break;
        }
        case 'REQUEST_ADJUSTMENT':
            inPhase('choosing_sample','shop_review','sample_rejected','shop_revision_requested','shop_approved','quote_sent');
            reason(payload.reason); requireFact(!state.order, 'ORDER_EXISTS');
            if (next.quoteId) currentQuote(next).status = 'superseded';
            next.currentBatchId = null; next.selection = null; next.shopDecision = null; next.quoteId = null;
            next.phase = 'awaiting_samples'; break;
        case 'SHOP_APPROVE_SAMPLE':
        case 'SHOP_REJECT_SAMPLE':
        case 'SHOP_REQUEST_REVISION': {
            inPhase('shop_review'); requireCurrentSample();
            const decision = event.type === 'SHOP_APPROVE_SAMPLE' ? 'approved' : event.type === 'SHOP_REJECT_SAMPLE' ? 'rejected' : 'revision_requested';
            next.shopDecision = { sampleId: state.selection.sampleId, decision, by: actorId, role: 'admin', at };
            if (decision !== 'approved') next.shopDecision.reason = reason(payload.reason);
            next.phase = decision === 'approved' ? 'shop_approved' : decision === 'rejected' ? 'sample_rejected' : 'shop_revision_requested'; break;
        }
        case 'SEND_QUOTATION': {
            inPhase('shop_approved'); requireCurrentSample();
            const quoteId = id(payload.quoteId);
            requireFact(!state.quotes.some(quote => quote.id === quoteId), 'DUPLICATE_QUOTE');
            next.quotes.push({ id: quoteId, sampleId: state.selection.sampleId, ...price(payload), status: 'sent', sentBy: actorId, sentRole: 'admin', sentAt: at });
            next.quoteId = quoteId; next.phase = 'quote_sent'; break;
        }
        case 'ACCEPT_QUOTATION':
            inPhase('quote_sent'); requireCurrentQuote();
            Object.assign(currentQuote(next), { status: 'accepted', acceptedBy: actorId, acceptedAt: at });
            next.phase = 'quote_accepted'; break;
        case 'REJECT_QUOTATION':
            inPhase('quote_sent'); requireCurrentQuote(); reason(payload.reason);
            currentQuote(next).status = 'rejected'; next.phase = 'rejected';
            next.terminal = { kind: 'rejected', previousPhase: state.phase, reason: payload.reason.trim(), by: actorId, at }; break;
        case 'CREATE_ORDER': {
            requireFact(!state.order, 'DUPLICATE_ORDER'); inPhase('quote_accepted');
            const order = context.order, quote = currentQuote(state);
            requireFact(order && order.status === 'pending' && id(order.requestId) === state.request.id && id(order.customerId) === state.request.customerId
                && id(order.quoteId) === quote.id && ['subtotal','shippingFee','total'].every(field => money(order[field]) === money(quote[field])), 'INVALID_ORDER');
            next.order = { id: id(order.id), requestId: state.request.id, customerId: state.request.customerId, quoteId: quote.id,
                subtotal: quote.subtotal, shippingFee: quote.shippingFee, total: quote.total, deposit: quote.deposit, balance: quote.balance, createdAt: at };
            next.phase = 'awaiting_deposit'; break;
        }
        case 'CONFIRM_DEPOSIT':
        case 'CONFIRM_BALANCE': {
            const stage = event.type === 'CONFIRM_DEPOSIT' ? 'deposit' : 'balance';
            inPhase(stage === 'deposit' ? 'awaiting_deposit' : 'awaiting_balance');
            const receipt = context.receipt;
            requireFact(receipt && receipt.status === 'paid' && receipt.stage === stage && id(receipt.orderId) === state.order.id
                && id(receipt.confirmedBy) === actorId && Date.parse(time(receipt.confirmedAt)) <= Date.parse(at)
                && money(receipt.amount) === money(state.order[stage]), 'INVALID_RECEIPT');
            const earliest = stage === 'balance' ? state.production.finishedAt : state.order.createdAt;
            requireFact(Date.parse(time(receipt.confirmedAt)) >= Date.parse(earliest), 'INVALID_RECEIPT_TIME');
            requireFact(!state.receipts.some(item => item.id === id(receipt.id) || item.stage === stage), 'DUPLICATE_RECEIPT');
            next.receipts.push({ id: id(receipt.id), orderId: state.order.id, stage, status: 'paid', amount: decimal(money(receipt.amount)),
                confirmedBy: actorId, confirmedRole: 'admin', confirmedAt: time(receipt.confirmedAt) });
            next.phase = stage === 'deposit' ? 'awaiting_production' : 'awaiting_shipping'; break;
        }
        case 'START_PRODUCTION':
            requireFact(facts(state).deposit, 'DEPOSIT_REQUIRED'); inPhase('awaiting_production');
            next.production.startedAt = at; next.production.startedBy = actorId; next.phase = 'producing'; break;
        case 'FINISH_PRODUCT':
            inPhase('producing'); next.production.finishedAt = at; next.production.finishedBy = actorId; next.phase = 'awaiting_balance'; break;
        case 'SHIP_ORDER':
            requireFact(facts(state).balance, 'FULL_PAYMENT_REQUIRED'); inPhase('awaiting_shipping');
            next.delivery.shippedAt = at; next.delivery.shippedBy = actorId; next.phase = 'shipping'; break;
        case 'COMPLETE_ORDER': {
            inPhase('shipping');
            const delivery = context.delivery;
            requireFact(delivery?.status === 'delivered' && id(delivery.orderId) === state.order.id
                && id(delivery.confirmedBy) === actorId && Date.parse(time(delivery.confirmedAt)) <= Date.parse(at), 'DELIVERY_REQUIRED');
            next.delivery.completedAt = at; next.delivery.completedBy = actorId; next.phase = 'completed'; break;
        }
        case 'CANCEL_REQUEST':
            requireFact(!state.order, 'CONTROLLED_CANCELLATION_REQUIRED');
            next.terminal = { kind: 'cancelled', previousPhase: state.phase, reason: reason(payload.reason), by: actorId, at };
            next.phase = 'cancelled'; break;
    }
    next.revision++;
    next.history.push({ type: event.type, by: actorId, role: actor.role, at, revision: next.revision,
        ...(typeof payload.reason === 'string' ? { reason: payload.reason.trim() } : {}),
        ...(payload.sampleId ? { sampleId: id(payload.sampleId) } : {}),
        ...(payload.quoteId ? { quoteId: id(payload.quoteId) } : {}),
        ...(event.type.startsWith('CONFIRM_') ? { receiptId: id(context.receipt.id) } : {}) });
    facts(next);
    return next;
}
function getProgress(state) {
    const unknown = (mode, overallStatus, issue) => ({ mode, overallStatus, requiresReview: true, issue,
        steps: STEP_LABELS.map((label, index) => ({ number: index + 1, label, status: 'unknown', blocked: true })) });
    if (state?.workflowVersion !== VERSION) {
        const status = state?.status === 'cancelled' || state?.order_status === 'cancelled' ? 'cancelled'
            : state?.status === 'rejected' ? 'rejected' : 'needs_review';
        return unknown('legacy', status, 'Không suy diễn dữ liệu cũ thành bằng chứng AI, shop xác nhận hoặc đã thu tiền.');
    }
    let proof;
    try { proof = facts(state); } catch (error) { return unknown('v2', 'needs_review', error.code || 'INVALID_STATE'); }
    const phase = state.terminal?.previousPhase || state.phase;
    const phaseStep = { draft: 0, awaiting_samples: 1, generating_samples: 1, choosing_sample: 1,
        shop_review: 2, sample_rejected: 2, shop_revision_requested: 1, shop_approved: 3,
        quote_sent: 3, quote_accepted: 3, awaiting_deposit: 4, awaiting_production: 5,
        producing: 5, awaiting_balance: 6, awaiting_shipping: 7, shipping: 7, completed: 7 };
    const completed = [proof.submitted, proof.selected && phase !== 'shop_revision_requested', proof.approved,
        proof.ordered, proof.deposit, proof.finished, proof.balance, proof.complete];
    const active = phaseStep[phase];
    const terminal = Boolean(state.terminal);
    const overallStatus = state.terminal?.kind || (state.phase === 'completed' ? 'completed'
        : state.phase === 'sample_rejected' ? 'rejected' : ['generating_samples','quote_accepted','producing','shipping'].includes(state.phase) ? 'processing' : 'waiting');
    return { mode: 'v2', overallStatus, requiresReview: false, terminal, currentStep: active + 1,
        steps: STEP_LABELS.map((label, index) => {
            let status = completed[index] ? 'completed' : 'waiting';
            if (index === active && !completed[index]) status = terminal ? state.terminal.kind
                : state.phase === 'sample_rejected' ? 'rejected' : overallStatus === 'processing' ? 'processing' : 'waiting';
            return { number: index + 1, label, status, blocked: terminal && !completed[index] };
        }),
        amounts: proof.ordered ? (() => {
            const collected = state.receipts.reduce((sum, receipt) => sum + money(receipt.amount), 0n);
            const total = money(state.order.total);
            return { deposit: state.order.deposit, balance: state.order.balance,
                collected: decimal(collected), total: state.order.total, remaining: decimal(total - collected) };
        })() : null };
}
module.exports = { VERSION, PHASES, EVENT_ROLES, STEP_LABELS, createState, transition, getProgress };
