/** 5D.1 READ ONLY. No pool/connection creation, transactions, writes or AI.
 * actor must come from verified backend authentication, never HTTP body/query.
 * Loader -> adapter -> state machine stays authoritative. Raw snapshots stay private.
 * Multi-SELECT reads are revision-checked, not an atomic transaction snapshot.
 */
const { isDeepStrictEqual } = require('node:util');
const { resolveV2TimestampPolicy } = require('./handmadeTimestampPolicy');
const { loadHandmadeSnapshot } = require('./handmadeReadLoader');
const { resolveHandmadeAccess } = require('./handmadeActivation');
const { EVENT_ROLES, transition, getProgress } = require('./handmadeStateMachine');
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const validId = value => ['string', 'number'].includes(typeof value) && /^[1-9][0-9]*$/.test(String(value)) && (typeof value !== 'number' || Number.isSafeInteger(value));
const json = value => typeof value === 'string' ? JSON.parse(value) : value;
function auditTime(value, timezone) {
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
    if (typeof value !== 'string') throw new Error('Invalid audit time');
    let iso = value;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,3})?$/.test(iso)) {
        if (typeof timezone !== 'string' || !/^(?:[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/.test(timezone)) throw new Error('Explicit timezone required');
        iso = iso.replace(' ', 'T') + timezone;
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(iso) || !Number.isFinite(Date.parse(iso))) throw new Error('Invalid audit time');
    return new Date(iso).toISOString();
}
// Ask the existing pure reducer about eligibility, without persisting its result.
// Missing form input is reported separately; no fabricated price/receipt/order is used.
// These hints are NEVER write permissions: this release exposes GET only.
function deriveWorkflowActions(state, actor) {
    if (getProgress(state).requiresReview) return [];
    const at = state.history.at(-1)?.at || state.request.submittedAt;
    if (!at) return [];
    const sample = state.selection?.sampleId;
    const firstOption = state.batches.find(batch => batch.id === state.currentBatchId)?.options[0]?.id;
    const probes = [
        ['SELECT_SAMPLE', { sampleId: firstOption }, []],
        ['REQUEST_ADJUSTMENT', {}, ['REASON_REQUIRED']],
        ['SHOP_APPROVE_SAMPLE', { sampleId: sample }, []],
        ['SHOP_REJECT_SAMPLE', { sampleId: sample }, ['REASON_REQUIRED']],
        ['SHOP_REQUEST_REVISION', { sampleId: sample }, ['REASON_REQUIRED']],
        ['SEND_QUOTATION', { sampleId: sample }, ['INVALID_ID']],
        ['ACCEPT_QUOTATION', { quoteId: state.quoteId }, []],
        ['REJECT_QUOTATION', { quoteId: state.quoteId }, ['REASON_REQUIRED']],
        ['CANCEL_REQUEST', {}, ['REASON_REQUIRED']],
    ];
    const hints = [];
    for (const [event, payload, needsInputCodes] of probes) {
        if (!EVENT_ROLES[event].split('|').includes(actor.role)) continue;
        let requiresInput = false;
        try { transition(state, { type: event, payload, expectedRevision: state.revision }, { actor, at }); }
        catch (error) { if (!needsInputCodes.includes(error.code)) continue; requiresInput = true; }
        hints.push({ event, stateEligible: true, requiresInput, enabled: false, blockedReason: 'READ_ONLY_STAGE' });
    }
    return hints;
}
function createHandmadeReadService({ loadSnapshot = loadHandmadeSnapshot, resolveAccess = resolveHandmadeAccess, projectDetail = null, clock = () => new Date() } = {}) {
    return async function readHandmadeStatus(executor, { requestId, actor, databaseTimeZone } = {}) {
        if (!actor || !validId(actor.id)) throw fail(401, 'AUTH_REQUIRED', 'Bạn cần đăng nhập để xem yêu cầu.');
        if (!['customer', 'admin'].includes(actor.role)) throw fail(403, 'FORBIDDEN', 'Không có quyền xem yêu cầu.');
        if (!validId(requestId)) throw fail(400, 'INVALID_REQUEST_ID', 'Mã yêu cầu không hợp lệ.');
        const viewer = { id: String(actor.id), role: actor.role };
        const id = String(requestId);
        const run = typeof executor === 'function' ? executor : typeof executor?.execute === 'function' ? executor.execute.bind(executor) : typeof executor?.query === 'function' ? executor.query.bind(executor) : null;
        if (!run) throw fail(503, 'READ_UNAVAILABLE', 'Không thể đọc trạng thái lúc này.');
        async function select(sql, params = []) {
            if (!/^SELECT\s/i.test(sql) || /;|--|\/\*|\b(?:INTO|FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE)\b/i.test(sql)) throw fail(503, 'NON_READ_QUERY', 'Không thể đọc trạng thái lúc này.');
            let result;
            try { result = await run(sql, params); }
            catch { throw fail(503, 'READ_UNAVAILABLE', 'Không thể đọc trạng thái lúc này.'); }
            if (!Array.isArray(result) || !Array.isArray(result[0])) throw fail(503, 'READ_UNAVAILABLE', 'Không thể đọc trạng thái lúc này.');
            return result;
        }
        const readOnly = { execute: select, query: select };
        const [users] = await select('SELECT id, role FROM users WHERE id = ? LIMIT 2', [viewer.id]);
        if (users.length !== 1 || String(users[0].id) !== viewer.id || users[0].role !== viewer.role) throw fail(403, 'FORBIDDEN', 'Quyền tài khoản không còn phù hợp. Vui lòng đăng nhập lại.');
        // Internal row only: do not publish note/contact fields from SELECT *.
        const [requests] = await select('SELECT * FROM custom_requests WHERE id = ?' + (viewer.role === 'customer' ? ' AND user_id = ?' : '') + ' LIMIT 2', viewer.role === 'customer' ? [id, viewer.id] : [id]);
        if (!requests.length) throw fail(404, 'NOT_FOUND', 'Không tìm thấy yêu cầu Handmade.');
        const request = requests[0];
        if (requests.length !== 1 || String(request.id) !== id || !validId(request.user_id) || (viewer.role === 'customer' && String(request.user_id) !== viewer.id)) throw fail(404, 'NOT_FOUND', 'Không tìm thấy yêu cầu Handmade.');
        const response = (classification, reasonCodes = []) => ({
            request: { id, legacyStatus: request.status }, classification,
            mode: classification === 'requiresReview' ? 'needs_review' : classification,
            requiresReview: classification === 'requiresReview', phase: null, revision: null, progress: null,
            featureEnabled: false, writesEnabled: false, legacyAllowed: false,
            allowedActions: ['READ_STATUS'], workflowActionHints: [], reasonCodes,
            consistency: 'caller_managed_selects',
        });
        const review = code => response('requiresReview', [code]);
        // Only marked NEW V2 rows with matching initial audit prove UTC.
        let timePolicy;
        try { timePolicy = await resolveV2TimestampPolicy(readOnly, request); }
        catch { throw fail(503, 'READ_UNAVAILABLE', 'Không thể đọc trạng thái lúc này.'); }
        if (timePolicy.invalid || (timePolicy.timezone && databaseTimeZone != null && databaseTimeZone !== timePolicy.timezone)) return review('TIMESTAMP_POLICY_REQUIRES_REVIEW');
        if (timePolicy.timezone) databaseTimeZone = timePolicy.timezone;
        let access;
        try { access = await resolveAccess(readOnly, request, viewer, { databaseTimeZone }); }
        catch (error) { if (error.status === 404) throw fail(404, 'NOT_FOUND', 'Không tìm thấy yêu cầu Handmade.'); throw fail(503, 'READ_UNAVAILABLE', 'Không thể đọc trạng thái lúc này.'); }
        if (access.mode !== 'legacy' && access.mode !== 'v2') return review('REGISTRATION_REQUIRES_REVIEW');
        const loaded = await loadSnapshot(readOnly, { requestId: id, actor: viewer, ...(access.mode === 'v2' ? { v2Source: { table: 'handmade_workflows' } } : {}), databaseTimeZone });
        if (loaded.status === 'forbidden') throw fail(403, 'FORBIDDEN', 'Không có quyền xem yêu cầu.');
        if (loaded.status === 'not_found') throw fail(404, 'NOT_FOUND', 'Không tìm thấy yêu cầu Handmade.');
        if (loaded.status === 'query_error') throw fail(503, 'READ_UNAVAILABLE', 'Không thể đọc trạng thái lúc này.');
        if (loaded.status !== 'ok' || loaded.requiresReview || !loaded.snapshot || String(loaded.snapshot.request.id) !== id || String(loaded.snapshot.request.user_id) !== String(request.user_id)) return review('DATA_REQUIRES_REVIEW');
        if (access.mode === 'legacy') {
            if (loaded.classification !== 'legacy' || loaded.adaptation?.mode !== 'legacy') return review('DATA_REQUIRES_REVIEW');
            return { ...response('legacy'), legacyAllowed: access.legacy_allowed === true };
        }
        if (access.registration_valid !== true || loaded.classification !== 'v2' || loaded.adaptation?.mode !== 'v2' || loaded.adaptation.requiresReview || !loaded.adaptation.state) return review('REGISTRATION_REQUIRES_REVIEW');
        const state = loaded.adaptation.state;
        if (state.request.id !== id || state.request.customerId !== String(request.user_id)) return review('DATA_REQUIRES_REVIEW');
        const workflowFields = ['custom_request_id', 'customer_id', 'workflow_version', 'origin', 'phase', 'revision', 'workflow_json', 'evidence_json', 'system_principals_json'];
        const auditFields = ['id', 'custom_request_id', 'customer_id', 'revision', 'event_type', 'actor_kind', 'actor_user_id', 'system_actor_id', 'recorded_at', 'ai_option_id', 'selection_event_id'];
        if (projectDetail) auditFields.push('evidence_json');
        const [columns] = await select("SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('handmade_workflows','handmade_workflow_events')");
        if (!workflowFields.every(column => columns.some(row => row.TABLE_NAME === 'handmade_workflows' && row.COLUMN_NAME === column)) || !auditFields.every(column => columns.some(row => row.TABLE_NAME === 'handmade_workflow_events' && row.COLUMN_NAME === column))) return review('AUDIT_SCHEMA_UNAVAILABLE');
        const [registrations] = await select('SELECT custom_request_id, customer_id, workflow_version, origin, phase, revision, workflow_json, evidence_json, system_principals_json FROM handmade_workflows WHERE custom_request_id = ? LIMIT 2', [id]);
        const [events] = await select('SELECT id, custom_request_id, customer_id, revision, event_type, actor_kind, actor_user_id, system_actor_id, recorded_at, ai_option_id, selection_event_id' + (projectDetail ? ', evidence_json' : '') + ' FROM handmade_workflow_events WHERE custom_request_id = ? ORDER BY revision', [id]);
        try {
            if (registrations.length !== 1) throw new Error('Registration changed');
            const row = registrations[0], snapshot = loaded.snapshot;
            if (String(row.custom_request_id) !== id || String(row.customer_id) !== String(request.user_id) || Number(row.workflow_version) !== 2 || row.origin !== 'new_ai_request' || row.phase !== state.phase || Number(row.revision) !== state.revision
                || !isDeepStrictEqual(json(row.workflow_json), snapshot.workflow) || !isDeepStrictEqual(json(row.evidence_json), snapshot.evidence)
                || !isDeepStrictEqual(json(row.system_principals_json), snapshot.principals.filter(p => p.role === 'system'))) throw new Error('Checkpoint mismatch');
            if (events.length !== state.history.length) throw new Error('Incomplete audit');
            const byId = new Map();
            for (let index = 0; index < events.length; index++) {
                const event = events[index], h = state.history[index];
                if (!validId(event.id) || byId.has(String(event.id)) || String(event.custom_request_id) !== id || String(event.customer_id) !== String(request.user_id) || Number(event.revision) !== h.revision || event.event_type !== h.type || event.actor_kind !== h.role || String(event.actor_user_id ?? event.system_actor_id) !== h.by || auditTime(event.recorded_at, databaseTimeZone) !== h.at) throw new Error('Audit mismatch');
                if ((event.actor_kind === 'system' && (event.actor_user_id != null || !event.system_actor_id)) || (event.actor_kind !== 'system' && (event.actor_user_id == null || event.system_actor_id != null))) throw new Error('Ambiguous actor');
                byId.set(String(event.id), event);
            }
            for (const selection of snapshot.evidence.selections || []) {
                const event = byId.get(String(selection.id));
                if (!event || event.event_type !== 'SELECT_SAMPLE' || String(event.ai_option_id) !== String(selection.ai_option_id) || String(event.actor_user_id) !== String(selection.customer_id)) throw new Error('Selection audit mismatch');
            }
            for (const decision of snapshot.evidence.shop_decisions || []) {
                const event = byId.get(String(decision.id));
                const type = { approved: 'SHOP_APPROVE_SAMPLE', rejected: 'SHOP_REJECT_SAMPLE', revision_requested: 'SHOP_REQUEST_REVISION' }[decision.decision];
                if (!event || event.event_type !== type || String(event.ai_option_id) !== String(decision.ai_option_id) || String(event.selection_event_id) !== String(decision.selection_id) || String(event.actor_user_id) !== String(decision.confirmed_by)) throw new Error('Decision audit mismatch');
            }
        } catch { return review('CHECKPOINT_AUDIT_MISMATCH'); }
        let detail;
        if (projectDetail) {
            try { detail = await projectDetail(readOnly, loaded, { events, databaseTimeZone, now: clock().toISOString() }); }
            catch (error) {
                if (error.status === 503) throw error;
                return review('DETAIL_REQUIRES_REVIEW');
            }
        }
        // Recheck after ALL projection SELECTs, not only after the initial loader.
        const [latest] = await select('SELECT phase, revision FROM handmade_workflows WHERE custom_request_id = ? LIMIT 2', [id]);
        if (latest.length !== 1 || latest[0].phase !== state.phase || Number(latest[0].revision) !== state.revision) return review('DATA_CHANGED_DURING_READ');
        const progress = getProgress(state);
        if (progress.requiresReview || !isDeepStrictEqual(progress, loaded.adaptation.progress)) return review('DATA_REQUIRES_REVIEW');
        return { ...response('v2'), phase: state.phase, revision: state.revision, progress,
            featureEnabled: access.feature_enabled === true, registrationValid: true,
            workflowActionHints: deriveWorkflowActions(state, viewer), consistency: 'revision_checked_reads',
            ...(projectDetail ? { detail } : {}) };
    };
}
const readHandmadeStatus = createHandmadeReadService();
function createHandmadeDetailReadService(options = {}) {
    return createHandmadeReadService({ ...options, projectDetail: require('./handmadeDetailProjection').projectHandmadeDetail });
}
const readHandmadeDetail = createHandmadeDetailReadService();
module.exports = { readHandmadeStatus, readHandmadeDetail, createHandmadeReadService, createHandmadeDetailReadService, deriveWorkflowActions };
