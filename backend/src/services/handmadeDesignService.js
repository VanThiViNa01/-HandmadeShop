// Phases 5D.3–5D.4 isolated test runtime. No live pool, dotenv, AI or quotation/order/payment writes.
const crypto = require('node:crypto');
const machine = require('./handmadeStateMachine');
const { readHandmadeStatus } = require('./handmadeReadService');
const { loadHandmadeSnapshot } = require('./handmadeReadLoader');
const { POLICY, sqlUtc } = require('./handmadeTimestampPolicy');
const { verifyAssets } = require('./handmadeDemoCatalog');
const { normalizeQuote, commercial, readOfficialQuotation } = require('./handmadeQuotationRules');
const { ROOT, openTestDb } = require('../../scripts/lib/handmadeTestDb');
const { validateIdentity } = require('../../scripts/verifyHandmadeTestInstance');
const WORKER = Object.freeze({ id: 'DEMO_5D3_WORKER', role: 'system' });
const fail = (status, code, message) => Object.assign(new Error(message || code), { status, code });
const decode = value => typeof value === 'string' ? JSON.parse(value) : structuredClone(value);
const id = value => ['string','number'].includes(typeof value) && /^[1-9][0-9]*$/.test(String(value)) && (typeof value !== 'number' || Number.isSafeInteger(value));
function validate({ actor, requestId, action, input = {}, idempotencyKey }) {
    if (!actor || !id(actor.id)) throw fail(401, 'AUTH_REQUIRED', 'Bạn cần đăng nhập.');
    if (!['customer','admin'].includes(actor.role) || (['publish','approve','quote'].includes(action) && actor.role !== 'admin') || (['select','adjust','acceptQuote','rejectQuote'].includes(action) && actor.role !== 'customer')) throw fail(403, 'FORBIDDEN', 'Không có quyền thao tác.');
    if (!id(requestId)) throw fail(400, 'INVALID_REQUEST_ID');
    if (!['list','publish','select','adjust','approve','quote','acceptQuote','rejectQuote'].includes(action)) throw fail(400, 'INVALID_ACTION');
    if (action === 'list') return {};
    const quoteFields = ['expectedRevision','batchId','optionId','selectionId','approvalId','baseUnitPrice','additionalUnitCost','additionalCostNote','quantity','shippingFee','completionDays','note','expiresAt'];
    const allowed = action === 'quote' ? quoteFields : ['acceptQuote','rejectQuote'].includes(action) ? ['expectedRevision','quoteId','quoteVersion', ...(action === 'rejectQuote' ? ['reason'] : [])] : action === 'approve' ? ['expectedRevision','batchId','optionId','selectionId'] : action === 'select' ? ['expectedRevision','batchId','optionId'] : action === 'adjust' ? ['expectedRevision','reason'] : ['expectedRevision'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !allowed.includes(k)) ||
        !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) throw fail(400, 'INVALID_INPUT');
    const normalized = { expectedRevision: input.expectedRevision };
    if (['select','approve','quote'].includes(action)) {
        if (!id(input.batchId) || !id(input.optionId)) throw fail(400, 'INVALID_OPTION');
        normalized.batchId = String(input.batchId); normalized.optionId = String(input.optionId);
    }
    if (action === 'approve' || action === 'quote') {
        if (!id(input.selectionId)) throw fail(400, 'INVALID_SELECTION');
        normalized.selectionId = String(input.selectionId);
    }
    if (action === 'quote') {
        if (!id(input.approvalId)) throw fail(400, 'INVALID_APPROVAL');
        normalized.approvalId = String(input.approvalId); Object.assign(normalized, normalizeQuote(input));
    }
    if (['acceptQuote','rejectQuote'].includes(action)) {
        if (!id(input.quoteId) || !Number.isSafeInteger(input.quoteVersion) || input.quoteVersion < 1) throw fail(400, 'INVALID_QUOTATION');
        normalized.quoteId = String(input.quoteId); normalized.quoteVersion = input.quoteVersion;
    }
    if (action === 'adjust' || action === 'rejectQuote') {
        if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input.reason)) throw fail(400, 'INVALID_REASON');
        normalized.reason = input.reason.trim();
    }
    if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9:_-]{16,100}$/.test(idempotencyKey)) throw fail(400, 'INVALID_IDEMPOTENCY_KEY');
    const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
    return { normalized, inputHash: hash(normalized), eventKey: 'D5D3_' + hash([String(actor.id), String(requestId), action, idempotencyKey]) };
}
async function checkedState(db, requestId, actor) {
    const status = await readHandmadeStatus(db, { requestId, actor });
    if (status.classification !== 'v2' || status.requiresReview) throw fail(409, 'DATA_REQUIRES_REVIEW', 'Yêu cầu cần kiểm tra; không tự đổi luồng cũ.');
    const loaded = await loadHandmadeSnapshot(db, { requestId, actor, databaseTimeZone: '+00:00', v2Source: { table: 'handmade_workflows' } });
    if (loaded.requiresReview || !loaded.adaptation?.state || loaded.adaptation.state.revision !== status.revision ||
        loaded.snapshot.workflow.timestamp_policy !== POLICY) throw fail(409, 'DATA_REQUIRES_REVIEW');
    return { status, loaded };
}
async function view(db, requestId, actor, now = new Date().toISOString()) {
    const { status, loaded } = await checkedState(db, requestId, actor), state = loaded.adaptation.state, snapshot = loaded.snapshot;
    let batch = null, options = [];
    if (state.currentBatchId) {
        const [batches] = await db.query('SELECT id, custom_request_id, status, provider, model, is_demo FROM handmade_ai_batches WHERE id = ? AND custom_request_id = ? LIMIT 2', [state.currentBatchId, requestId]);
        const [rows] = await db.query('SELECT id, batch_id, custom_request_id, option_number, image_url, mime_type, is_demo, selected_at FROM handmade_ai_options WHERE custom_request_id = ? AND batch_id = ? ORDER BY option_number', [requestId, state.currentBatchId]);
        const [events] = await db.query("SELECT evidence_json FROM handmade_workflow_events WHERE custom_request_id = ? AND event_type = 'AI_SAMPLES_READY' ORDER BY revision", [requestId]);
        const proofs = events.map(e => decode(e.evidence_json).proof).filter(p => p && String(p.batch_id) === state.currentBatchId);
        if (batches.length !== 1 || batches[0].is_demo !== 1 || batches[0].provider !== 'TEST_DEMO' || batches[0].status !== 'ready' ||
            rows.length !== 3 || proofs.length !== 1 || proofs[0].source !== 'DEMO' || proofs[0].options?.length !== 3) throw fail(409, 'DEMO_PROOF_REQUIRED');
        const catalog = verifyAssets();
        options = rows.map(row => {
            const proof = proofs[0].options.find(p => String(p.id) === String(row.id));
            if (row.is_demo !== 1 || row.mime_type !== 'image/svg+xml' || !proof || proof.source !== 'DEMO' || typeof proof.title !== 'string' || proof.imageUrl !== row.image_url || !catalog.some(c => c.imageUrl === row.image_url) || typeof proof.description !== 'string') throw fail(409, 'DEMO_PROOF_REQUIRED');
            return { id: String(row.id), batchId: String(row.batch_id), imageUrl: row.image_url, description: proof.description, title: proof.title,
                source: 'DEMO', status: state.selection?.sampleId === String(row.id) ? 'selected' : state.selection ? 'not_selected' : 'available' };
        });
        batch = { id: state.currentBatchId, status: 'ready', source: 'DEMO', aiCalled: false };
    }
    const adjustments = snapshot.evidence.adjustments || [];
    const [adjustmentEvents] = await db.query("SELECT id, customer_id, actor_user_id, evidence_json FROM handmade_workflow_events WHERE custom_request_id = ? AND event_type = 'REQUEST_ADJUSTMENT' ORDER BY revision", [requestId]);
    if (adjustmentEvents.length !== adjustments.length || adjustments.some(a => {
        const event = adjustmentEvents.find(e => String(e.id) === String(a.id));
        if (!event) return true;
        const proof = decode(event.evidence_json);
        return String(a.customer_id) !== String(snapshot.request.user_id) || String(event.actor_user_id) !== String(a.customer_id) ||
            String(event.customer_id) !== String(a.customer_id) || String(a.custom_request_id) !== String(requestId) ||
            proof.payload?.reason !== a.reason || proof.at !== a.at;
    })) throw fail(409, 'ADJUSTMENT_AUDIT_MISMATCH');
    const quotation = await readOfficialQuotation(db, loaded, now);
    const latest = await readHandmadeStatus(db, { requestId, actor });
    if (latest.requiresReview || latest.revision !== status.revision) throw fail(409, 'DATA_CHANGED_DURING_READ');
    return { requestId: String(requestId), revision: status.revision, phase: status.phase, progress: status.progress,
        quotation, batch, options, selectedOptionId: state.selection?.sampleId || null, selectionId: snapshot.workflow.selection_id == null ? null : String(snapshot.workflow.selection_id),
        shopConfirmed: Boolean(state.shopDecision?.decision === 'approved'),
        confirmedSample: state.shopDecision?.decision === 'approved' ? { id: state.shopDecision.sampleId, batchId: state.selection.batchId,
            selectionId: String(snapshot.workflow.selection_id), decisionId: String(snapshot.workflow.shop_decision_id),
            confirmedBy: state.shopDecision.by, confirmedAt: state.shopDecision.at } : null,
        adjustments: (snapshot.evidence.adjustments || []).map(a => ({ id: String(a.id), reason: a.reason, at: a.at })),
        source: 'DEMO', aiCalled: false, testDemo: true };
}
function createHandmadeDesignService({ openDb = openTestDb, clock = () => new Date() } = {}) {
    async function run(action, args) {
        const { actor, requestId } = args, data = validate({ ...args, action });
        const db = await openDb(), expected = { datadir: ROOT+'/data', basedir: ROOT+'/runtime', pid_file: ROOT+'/run/mariadb.pid', tmpdir: ROOT+'/tmp', log_error: ROOT+'/logs/mariadb-error.log' };
        let begun = false;
        const verify = async () => validateIdentity(await db.verify(), expected, 'handmade_shop_test');
        const write = async (sql, params = []) => { await verify(); return db.query(sql, params); };
        try {
            await verify();
            if (action === 'list') return await view(db, requestId, actor, clock().toISOString());
            await write('START TRANSACTION'); begun = true;
            const [users] = await db.query('SELECT id, role FROM users WHERE id = ? FOR UPDATE', [actor.id]);
            if (users.length !== 1 || String(users[0].id) !== String(actor.id) || users[0].role !== actor.role) throw fail(403, 'FORBIDDEN');
            const [requests] = await db.query('SELECT * FROM custom_requests WHERE id = ?' + (actor.role === 'customer' ? ' AND user_id = ?' : '') + ' FOR UPDATE', actor.role === 'customer' ? [requestId, actor.id] : [requestId]);
            if (requests.length !== 1) throw fail(404, 'NOT_FOUND');
            const [registrations] = await db.query('SELECT * FROM handmade_workflows WHERE custom_request_id = ? FOR UPDATE', [requestId]);
            if (registrations.length !== 1) throw fail(409, 'V2_REGISTRATION_REQUIRED');
            const { loaded } = await checkedState(db, requestId, actor), state = loaded.adaptation.state;
            const [retries] = await db.query('SELECT custom_request_id, evidence_json FROM handmade_workflow_events WHERE event_key = ? LIMIT 2', [data.eventKey]);
            if (retries.length) {
                const proof = decode(retries[0].evidence_json);
                if (retries.length !== 1 || String(retries[0].custom_request_id) !== String(requestId) || proof.operation !== action ||
                    String(proof.requested_by) !== String(actor.id) || proof.input_hash !== data.inputHash) throw fail(409, 'IDEMPOTENCY_CONFLICT');
                const result = await view(db, requestId, actor, clock().toISOString()); await write('COMMIT'); begun = false;
                return { ...result, replayed: true };
            }
            if (state.revision !== data.normalized.expectedRevision) throw fail(409, 'STALE_REVISION');
            const stored = registrations[0], workflow = decode(stored.workflow_json), evidence = decode(stored.evidence_json), principals = decode(stored.system_principals_json);
            const at = clock().toISOString(), stamp = sqlUtc(at);
            let type, payload = {}, context = { actor, at }, proof = null, eventOptionId = null;
            if (action === 'quote') {
                const n = data.normalized;
                if (state.phase !== 'shop_approved' || state.shopDecision?.decision !== 'approved') throw fail(409, 'SHOP_APPROVAL_REQUIRED');
                if (String(workflow.current_batch_id) !== n.batchId || state.selection?.sampleId !== n.optionId ||
                    String(workflow.selection_id) !== n.selectionId || String(workflow.shop_decision_id) !== n.approvalId) throw fail(409, 'STALE_APPROVAL');
                if (n.expiresAt !== null && Date.parse(n.expiresAt) <= Date.parse(at)) throw fail(409, 'INVALID_EXPIRY');
                const [existing] = await db.query('SELECT id FROM handmade_proposals WHERE custom_request_id = ? AND approval_event_id = ? FOR UPDATE', [requestId, n.approvalId]);
                if (existing.length) throw fail(409, 'QUOTATION_ALREADY_EXISTS');
                const c = commercial(n), version = evidence.quote_versions.length + 1, note = 'TEST/DEMO ' + n.note;
                const [quote] = await write('INSERT INTO quotations (custom_request_id, quotation_code, unit_price, quantity, shipping_fee, total_amount, note, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                    [requestId, 'TEST_5D5_' + crypto.randomBytes(16).toString('hex'), c.unitPrice, c.quantity, c.shippingFee, c.total, note, 'sent', actor.id, stamp]);
                const [versions] = await db.query('SELECT COALESCE(MAX(version),0)+1 AS n FROM design_samples WHERE custom_request_id = ?', [requestId]);
                const image = state.batches.find(b => b.id === state.currentBatchId)?.options.find(o => o.id === n.optionId)?.imageUrl;
                if (!image) throw fail(409, 'STALE_SAMPLE');
                const [design] = await write('INSERT INTO design_samples (custom_request_id, version, image_url, note, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    [requestId, versions[0].n, image, 'TEST/DEMO projection of the shop approved option', 'approved', actor.id, stamp]);
                await write('INSERT INTO handmade_proposals (custom_request_id, quotation_id, quotation_version, design_sample_id, ai_option_id, approval_event_id, completion_days, status, confirmation_token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                    [requestId, quote.insertId, version, design.insertId, n.optionId, n.approvalId, n.completionDays, 'sent', crypto.randomUUID(), stamp]);
                type = 'SEND_QUOTATION'; payload = { quoteId: quote.insertId, sampleId: n.optionId, unitPrice: c.unitPrice, quantity: c.quantity, shippingFee: c.shippingFee };
                proof = { quotation_id: quote.insertId, version, custom_request_id: Number(requestId), ai_option_id: Number(n.optionId),
                    shop_decision_id: Number(n.approvalId), sent_at: at, commercial: c, note, completion_days: n.completionDays, expires_at: n.expiresAt };
                evidence.quote_versions.push(proof); workflow.quotation_id = quote.insertId;
            } else if (action === 'acceptQuote' || action === 'rejectQuote') {
                const n = data.normalized;
                if (state.phase !== 'quote_sent' || state.quoteId !== n.quoteId) throw fail(409, 'STALE_QUOTATION');
                const active = await readOfficialQuotation(db, loaded, at);
                if (!active || active.version !== n.quoteVersion || active.status !== 'sent') throw fail(409, 'STALE_QUOTATION');
                if (action === 'acceptQuote' && active.expired) throw fail(409, 'QUOTATION_EXPIRED');
                type = action === 'acceptQuote' ? 'ACCEPT_QUOTATION' : 'REJECT_QUOTATION';
                payload = { quoteId: n.quoteId, ...(action === 'rejectQuote' ? { reason: n.reason } : {}) };
                const accepted = action === 'acceptQuote';
                const [changed] = await write('UPDATE quotations SET status = ?, confirmed_at = ? WHERE id = ? AND custom_request_id = ? AND status = ?',
                    [accepted ? 'confirmed' : 'rejected', accepted ? stamp : null, n.quoteId, requestId, 'sent']);
                if (changed.affectedRows !== 1) throw fail(409, 'STALE_QUOTATION');
                const [proposal] = await write('UPDATE handmade_proposals SET status = ?, confirmed_at = ?, revision_note = ? WHERE custom_request_id = ? AND quotation_id = ? AND quotation_version = ? AND status = ? AND order_id IS NULL',
                    [accepted ? 'confirmed' : 'superseded', accepted ? stamp : null, accepted ? null : n.reason, requestId, n.quoteId, n.quoteVersion, 'sent']);
                if (proposal.affectedRows !== 1) throw fail(409, 'STALE_QUOTATION');
                proof = { quotation_id: Number(n.quoteId), version: n.quoteVersion, custom_request_id: Number(requestId), customer_id: requests[0].user_id,
                    decision: accepted ? 'accepted' : 'rejected', decided_at: at, ...(accepted ? {} : { reason: n.reason }) };
                evidence.quote_acceptances.push(proof);
            } else if (action === 'publish') {
                if (state.phase !== 'awaiting_samples') throw fail(409, 'OUT_OF_ORDER');
                const catalog = verifyAssets();
                const [pending] = await db.query("SELECT id FROM handmade_ai_batches WHERE custom_request_id = ? AND status = 'generating'", [requestId]);
                if (pending.length) throw fail(409, 'BATCH_IN_PROGRESS');
                const [attempts] = await db.query('SELECT COALESCE(MAX(attempt_no),0)+1 AS n FROM handmade_ai_batches WHERE custom_request_id = ?', [requestId]);
                const [batch] = await write('INSERT INTO handmade_ai_batches (custom_request_id, attempt_no, generation_key, prompt, status, provider, model, is_demo, created_at, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
                    [requestId, attempts[0].n, data.eventKey, 'DEMO fixed vector illustrations; no AI provider called', 'ready', 'TEST_DEMO', 'SELF_AUTHORED_SVG', stamp, stamp, stamp]);
                const options = [];
                for (let n = 0; n < 3; n++) {
                    const item = catalog[n];
                    const [option] = await write('INSERT INTO handmade_ai_options (custom_request_id, batch_id, option_number, image_url, selected_at, mime_type, is_demo, created_at) VALUES (?, ?, ?, ?, NULL, ?, 1, ?)',
                        [requestId, batch.insertId, n+1, item.imageUrl, 'image/svg+xml', stamp]);
                    options.push({ id: option.insertId, imageUrl: item.imageUrl, title: item.title, description: item.description, source: 'DEMO' });
                }
                type = 'AI_SAMPLES_READY'; context = { actor: WORKER, at, batch: { id: batch.insertId, requestId, origin: 'ai', status: 'ready', options } };
                proof = { batch_id: batch.insertId, custom_request_id: Number(requestId), kind: 'image_generation', status: 'ready', recorded_by: WORKER.id, recorded_at: at, is_demo: true, source: 'DEMO', ai_called: false, options };
                evidence.ai_batches.push(proof); workflow.current_batch_id = batch.insertId;
                if (!principals.some(p => p.id === WORKER.id)) principals.push(WORKER);
            } else if (action === 'approve') {
                if (state.phase !== 'shop_review' || !state.selection || state.shopDecision) throw fail(409, 'SAMPLE_NOT_AWAITING_APPROVAL');
                if (String(workflow.current_batch_id) !== data.normalized.batchId || state.selection.batchId !== data.normalized.batchId) throw fail(409, 'STALE_BATCH');
                if (state.selection.sampleId !== data.normalized.optionId) throw fail(409, 'STALE_SAMPLE');
                if (String(workflow.selection_id) !== data.normalized.selectionId) throw fail(409, 'STALE_SELECTION');
                const [options] = await db.query('SELECT id FROM handmade_ai_options WHERE custom_request_id = ? AND batch_id = ? AND id = ? AND selected_at IS NOT NULL FOR UPDATE', [requestId, data.normalized.batchId, data.normalized.optionId]);
                if (options.length !== 1) throw fail(409, 'STALE_SAMPLE');
                type = 'SHOP_APPROVE_SAMPLE'; payload = { sampleId: data.normalized.optionId }; eventOptionId = data.normalized.optionId;
                proof = { custom_request_id: Number(requestId), selection_id: Number(workflow.selection_id), ai_option_id: Number(data.normalized.optionId),
                    decision: 'approved', confirmed_by: actor.id, confirmed_at: at };
            } else if (action === 'select') {
                if (String(workflow.current_batch_id) !== data.normalized.batchId) throw fail(409, 'STALE_BATCH');
                const current = state.batches.find(b => b.id === state.currentBatchId);
                if (!current?.options.some(o => o.id === data.normalized.optionId)) throw fail(409, 'OPTION_NOT_IN_CURRENT_BATCH');
                if (state.selection?.sampleId === data.normalized.optionId) throw fail(409, 'ALREADY_SELECTED');
                type = 'SELECT_SAMPLE'; payload = { sampleId: data.normalized.optionId }; eventOptionId = data.normalized.optionId;
            } else {
                if (!['choosing_sample','shop_review','sample_rejected','shop_revision_requested'].includes(state.phase)) throw fail(409, 'OUT_OF_ORDER');
                type = 'REQUEST_ADJUSTMENT'; payload = { reason: data.normalized.reason };
            }
            let next;
            try { next = machine.transition(state, { type, payload, expectedRevision: state.revision }, context); }
            catch (error) { throw fail(409, error.code || 'INVALID_TRANSITION'); }
            if (action === 'select' || action === 'adjust') {
                await write('UPDATE handmade_ai_options SET selected_at = NULL WHERE custom_request_id = ? AND selected_at IS NOT NULL', [requestId]);
            }
            if (action === 'select') {
                const [changed] = await write('UPDATE handmade_ai_options SET selected_at = ? WHERE custom_request_id = ? AND batch_id = ? AND id = ?', [stamp, requestId, data.normalized.batchId, data.normalized.optionId]);
                if (changed.affectedRows !== 1) throw fail(409, 'OPTION_NOT_IN_CURRENT_BATCH');
                proof = { custom_request_id: Number(requestId), batch_id: Number(next.selection.batchId), ai_option_id: Number(next.selection.sampleId), customer_id: requests[0].user_id, selected_at: at };
            }
            const auditActor = context.actor;
            const [event] = await write('INSERT INTO handmade_workflow_events (custom_request_id, customer_id, revision, event_type, actor_kind, actor_user_id, system_actor_id, recorded_at, event_key, evidence_json, ai_option_id, selection_event_id, selection_event_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [requestId, requests[0].user_id, next.revision, type, auditActor.role, auditActor.role === 'system' ? null : auditActor.id, auditActor.role === 'system' ? auditActor.id : null, stamp, data.eventKey,
                    JSON.stringify({ test_demo: true, source: 'DEMO', ai_called: false, operation: action, requested_by: actor.id, input_hash: data.inputHash, payload, proof, at, timestamp_policy: POLICY }), eventOptionId, action === 'approve' ? workflow.selection_id : null, action === 'approve' ? 'SELECT_SAMPLE' : null]);
            if (action === 'select') { proof.id = event.insertId; evidence.selections.push(proof); workflow.selection_id = event.insertId; workflow.shop_decision_id = null; }
            if (action === 'approve') { proof.id = event.insertId; evidence.shop_decisions.push(proof); workflow.shop_decision_id = event.insertId; }
            if (action === 'adjust') {
                evidence.adjustments = evidence.adjustments || [];
                evidence.adjustments.push({ id: event.insertId, custom_request_id: Number(requestId), customer_id: requests[0].user_id, reason: payload.reason, at });
                workflow.current_batch_id = null; workflow.selection_id = null; workflow.shop_decision_id = null;
            }
            if (action === 'rejectQuote') workflow.terminal = { kind: next.terminal.kind, previous_phase: next.terminal.previousPhase, reason: next.terminal.reason, by: next.terminal.by, at: next.terminal.at };
            workflow.phase = next.phase; workflow.revision = next.revision;
            evidence.history = next.history.map(h => ({ revision: h.revision, type: h.type, actor_id: h.by, actor_role: h.role, at: h.at }));
            const [updated] = await write('UPDATE handmade_workflows SET phase = ?, revision = ?, updated_at = ?, workflow_json = ?, evidence_json = ?, system_principals_json = ? WHERE custom_request_id = ? AND revision = ?',
                [next.phase, next.revision, stamp, JSON.stringify(workflow), JSON.stringify(evidence), JSON.stringify(principals), requestId, state.revision]);
            if (updated.affectedRows !== 1) throw fail(409, 'STALE_REVISION');
            const result = await view(db, requestId, actor, clock().toISOString());
            await write('COMMIT'); begun = false;
            return { ...result, replayed: false };
        } catch (error) {
            if (begun) { try { await write('ROLLBACK'); } catch { throw fail(503, 'ROLLBACK_UNCONFIRMED'); } }
            if ([400,401,403,404,409,503].includes(error.status)) throw error;
            throw fail(503, 'DESIGN_UNAVAILABLE', 'Không thể xử lý mẫu thử nghiệm lúc này.');
        } finally { await db.close(); }
    }
    return { list: args => run('list', args), publishDemo: args => run('publish', args), select: args => run('select', args), adjust: args => run('adjust', args), approve: args => run('approve', args), sendQuote: args => run('quote', args), acceptQuote: args => run('acceptQuote', args), rejectQuote: args => run('rejectQuote', args) };
}
module.exports = { WORKER, validate, createHandmadeDesignService };
