// Exact commercial values for V2 only. No legacy pricing changes.
const { sqlUtc } = require('./handmadeTimestampPolicy');
const fail = code => Object.assign(new Error(code), { status: 400, code });
const decode = value => typeof value === 'string' ? JSON.parse(value) : value;
const MAX = 999999999999n;
const decimal = value => value / 100n + '.' + String(value % 100n).padStart(2, '0');
function cents(value) {
    if (typeof value !== 'string' || !/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) throw fail('INVALID_MONEY');
    const [whole, fraction = ''] = value.split('.');
    const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2,'0'));
    if (amount > MAX) throw fail('MONEY_OVERFLOW');
    return amount;
}
function commercial(input) {
    const base = cents(input.baseUnitPrice), extra = cents(input.additionalUnitCost), shipping = cents(input.shippingFee);
    if (base <= 0n || !Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 10000) throw fail('INVALID_PRICE');
    const unit = base + extra, subtotal = unit * BigInt(input.quantity), total = subtotal + shipping;
    if (unit > MAX || subtotal > MAX || total > MAX) throw fail('MONEY_OVERFLOW');
    const extraNote = typeof input.additionalCostNote === 'string' ? input.additionalCostNote.trim() : '';
    if (extraNote.length > 1000 || (extra > 0n && !extraNote)) throw fail('ADDITIONAL_COST_NOTE_REQUIRED');
    return { rulesVersion: 'HM_QUOTE_V1', baseUnitPrice: decimal(base), additionalUnitCost: decimal(extra),
        additionalCostNote: extraNote, unitPrice: decimal(unit), quantity: input.quantity,
        additionalCostTotal: decimal(extra * BigInt(input.quantity)), subtotal: decimal(subtotal), shippingFee: decimal(shipping), total: decimal(total) };
}
function normalizeQuote(input) {
    const amounts = commercial(input);
    if (!Number.isSafeInteger(input.completionDays) || input.completionDays < 1 || input.completionDays > 365) throw fail('INVALID_COMPLETION_DAYS');
    const note = input.note == null ? '' : typeof input.note === 'string' ? input.note.trim() : null;
    if (note === null || note.length > 2000) throw fail('INVALID_NOTE');
    let expiresAt = input.expiresAt ?? null;
    if (expiresAt !== null && (typeof expiresAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(expiresAt) ||
        !Number.isFinite(Date.parse(expiresAt)) || new Date(expiresAt).toISOString() !== expiresAt)) throw fail('INVALID_EXPIRY');
    return { ...amounts, completionDays: input.completionDays, note, expiresAt };
}
async function readOfficialQuotation(db, loaded, now) {
    const snapshot = loaded.snapshot, state = loaded.adaptation.state;
    if (!state.quoteId) return null;
    const invalid = () => Object.assign(new Error('QUOTATION_AUDIT_MISMATCH'), { status: 409, code: 'QUOTATION_AUDIT_MISMATCH' });
    const quote = state.quotes.find(q => q.id === state.quoteId);
    const version = snapshot.evidence.quote_versions.find(v => String(v.quotation_id) === state.quoteId);
    if (!version?.commercial) throw invalid();
    const c = version.commercial; let expected;
    try { expected = commercial(c); } catch { throw invalid(); }
    const raw = snapshot.tables.quotations.find(q => String(q.id) === state.quoteId);
    if (!raw || raw.note !== version.note || raw.created_at !== sqlUtc(quote.sentAt) || String(raw.created_by) !== quote.sentBy) throw invalid();
    if (JSON.stringify(c) !== JSON.stringify(expected) || c.unitPrice !== quote.unitPrice || c.quantity !== quote.quantity ||
        c.shippingFee !== quote.shippingFee || c.total !== quote.total || c.subtotal !== quote.subtotal) throw invalid();
    const [rows] = await db.query('SELECT * FROM handmade_proposals WHERE custom_request_id = ? AND quotation_id = ? LIMIT 2', [state.request.id, state.quoteId]);
    const [events] = await db.query("SELECT evidence_json FROM handmade_workflow_events WHERE custom_request_id = ? AND event_type = 'SEND_QUOTATION' ORDER BY revision", [state.request.id]);
    const matches = events.map(e => decode(e.evidence_json)).filter(e => String(e.proof?.quotation_id) === state.quoteId);
    if (rows.length !== 1 || matches.length !== 1) throw invalid();
    const p = rows[0], audit = matches[0].proof;
    if (JSON.stringify(audit) !== JSON.stringify(version) || String(p.ai_option_id) !== quote.sampleId ||
        String(p.approval_event_id) !== String(version.shop_decision_id) || p.quotation_version !== version.version ||
        p.completion_days !== version.completion_days ||
        (state.order ? String(p.order_id) !== state.order.id || quote.status !== 'accepted' : p.order_id != null) ||
        (quote.status === 'sent' && p.status !== 'sent') || (quote.status === 'accepted' && p.status !== 'confirmed') ||
        (quote.status === 'rejected' && p.status !== 'superseded')) throw invalid();
    const expiresAt = version.expires_at;
    if (expiresAt !== null && (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt)) || new Date(expiresAt).toISOString() !== expiresAt ||
        Date.parse(expiresAt) <= Date.parse(quote.sentAt))) throw invalid();
    const decisions = snapshot.evidence.quote_acceptances.filter(a => String(a.quotation_id) === state.quoteId);
    if (quote.status !== 'sent') {
        const [decisionEvents] = await db.query("SELECT evidence_json FROM handmade_workflow_events WHERE custom_request_id = ? AND event_type IN ('ACCEPT_QUOTATION','REJECT_QUOTATION') ORDER BY revision", [state.request.id]);
        const logs = decisionEvents.map(e => decode(e.evidence_json)).filter(e => String(e.proof?.quotation_id) === state.quoteId);
        if (decisions.length !== 1 || logs.length !== 1 || JSON.stringify(logs[0].proof) !== JSON.stringify(decisions[0]) ||
            decisions[0].version !== version.version || decisions[0].decision !== quote.status ||
            String(decisions[0].customer_id) !== state.request.customerId) throw invalid();
    } else if (decisions.length) throw invalid();
    if (quote.status === 'accepted' && (p.confirmed_at !== sqlUtc(decisions[0].decided_at) || (expiresAt !== null && Date.parse(decisions[0].decided_at) >= Date.parse(expiresAt)))) throw invalid();
    if (quote.status === 'rejected' && (p.confirmed_at != null || p.revision_note !== decisions[0].reason || state.terminal?.reason !== decisions[0].reason)) throw invalid();
    return { id: state.quoteId, version: version.version, sampleId: quote.sampleId, approvalId: String(version.shop_decision_id),
        ...c, note: version.note, completionDays: version.completion_days, expiresAt,
        expired: expiresAt !== null && Date.parse(now) >= Date.parse(expiresAt),
        canAccept: quote.status === 'sent' && (expiresAt === null || Date.parse(now) < Date.parse(expiresAt)),
        status: quote.status, sentBy: quote.sentBy, sentAt: quote.sentAt, decidedAt: decisions[0]?.decided_at || null };
}
module.exports = { cents, decimal, commercial, normalizeQuote, readOfficialQuotation };
