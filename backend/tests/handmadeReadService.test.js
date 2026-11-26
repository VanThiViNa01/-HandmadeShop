// WRITTEN ONLY in resource-limited 5D.1. NOT RUN / NOT VERIFIED.
// All executors/authentication contexts below are fake; no MySQL connection is opened.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const machine = require('../src/services/handmadeStateMachine');
const { createHandmadeReadService, deriveWorkflowActions } = require('../src/services/handmadeReadService');
const NOW = '2026-10-27T03:00:00.000Z';
const owner = { id: 7, role: 'customer' }, admin = { id: 9, role: 'admin' };
function fixture(mode = 'v2') {
    const state = machine.transition(machine.createState({ requestId: 1, customerId: 7 }), { type: 'SUBMIT_REQUEST', payload: {}, expectedRevision: 0 }, { actor: owner, at: NOW });
    const request = { id: 1, user_id: 7, status: 'pending', admin_note: 'PRIVATE_ADMIN_NOTE', receiver_phone: 'PRIVATE_PHONE' };
    const workflow = { workflow_version: 2, origin: 'new_ai_request', custom_request_id: 1, customer_id: 7, initialized_at: NOW, phase: state.phase, revision: state.revision };
    const evidence = { history: state.history.map(h => ({ revision: h.revision, type: h.type, actor_id: h.by, actor_role: h.role, at: h.at })), selections: [], shop_decisions: [] };
    const snapshot = { request, workflow, evidence, principals: [owner, admin] };
    const config = {
        users: [owner, admin, { id: 8, role: 'customer' }], request,
        access: mode === 'v2' ? { mode: 'v2', registration_valid: true, feature_enabled: false, legacy_allowed: false } : { mode: 'legacy', legacy_allowed: true },
        loaded: { status: 'ok', classification: mode, requiresReview: false, snapshot, adaptation: mode === 'v2'
            ? { mode: 'v2', requiresReview: false, state, progress: machine.getProgress(state) }
            : { mode: 'legacy', requiresReview: false, state: null, progress: null } },
        registration: { custom_request_id: 1, customer_id: 7, workflow_version: 2, origin: 'new_ai_request', phase: state.phase, revision: state.revision, workflow_json: workflow, evidence_json: evidence, system_principals_json: [] },
        events: [{ id: 41, custom_request_id: 1, customer_id: 7, revision: 1, event_type: 'SUBMIT_REQUEST', actor_kind: 'customer', actor_user_id: 7, system_actor_id: null, recorded_at: NOW, ai_option_id: null, selection_event_id: null }],
        omitAuditColumn: false, changeRevision: false, queryError: false,
    };
    const calls = [];
    const execute = async (sql, params = []) => {
        calls.push({ sql, params });
        assert.match(sql, /^SELECT /); assert.doesNotMatch(sql, /FOR UPDATE|;|\bINSERT\b|\bDELETE\b/);
        if (config.queryError) throw Error('DO_NOT_LEAK_PASSWORD_OR_SQL');
        if (sql.includes('FROM users')) return [config.users.filter(u => String(u.id) === String(params[0])), []];
        if (sql.includes('FROM custom_requests')) return [[config.request].filter(r => String(r.id) === String(params[0]) && (!sql.includes('AND user_id') || String(r.user_id) === String(params[1]))), []];
        if (sql.includes('information_schema.COLUMNS')) {
            const columns = {
                handmade_workflows: ['custom_request_id', 'customer_id', 'workflow_version', 'origin', 'phase', 'revision', 'workflow_json', 'evidence_json', 'system_principals_json'],
                handmade_workflow_events: ['id', 'custom_request_id', 'customer_id', 'revision', 'event_type', 'actor_kind', 'actor_user_id', 'system_actor_id', 'recorded_at', 'ai_option_id', 'selection_event_id'],
            };
            return [Object.entries(columns).flatMap(([TABLE_NAME, names]) => names.filter(n => !config.omitAuditColumn || n !== 'event_type').map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME }))), []];
        }
        if (sql.includes('FROM handmade_workflow_events')) return [config.events, []];
        if (sql.startsWith('SELECT phase, revision')) return [[{ phase: state.phase, revision: state.revision + (config.changeRevision ? 1 : 0) }], []];
        if (sql.includes('FROM handmade_workflows')) return [[config.registration], []];
        throw Error('Unexpected mock query');
    };
    const dependencies = { resolveAccess: async () => config.access, loadSnapshot: async () => config.loaded };
    const run = (actor = owner, options = {}) => createHandmadeReadService(dependencies)({ execute }, { requestId: 1, actor, ...options });
    return { config, calls, dependencies, execute, run, state };
}
test('authentication is required before any query', async () => {
    const f = fixture(); await assert.rejects(f.run(null), { status: 401 }); assert.equal(f.calls.length, 0);
});
test('malformed ID and unsupported role cannot query storage', async () => {
    const f = fixture(); await assert.rejects(f.run(owner, { requestId: '1 OR 1=1' }), { status: 400 });
    await assert.rejects(f.run({ id: 7, role: 'system' }), { status: 403 }); assert.equal(f.calls.length, 0);
});
test('customer request query is owner-scoped; another customer gets 404', async () => {
    const f = fixture(); await assert.rejects(f.run({ id: 8, role: 'customer' }), { status: 404 });
    const call = f.calls.find(c => c.sql.includes('FROM custom_requests')); assert.match(call.sql, /AND user_id = \?/); assert.deepEqual(call.params, ['1', '8']);
});
test('stale or forged admin role is rejected against users', async () => {
    const f = fixture(); await assert.rejects(f.run({ id: 7, role: 'admin' }), { status: 403 });
    assert.equal(f.calls.some(c => c.sql.includes('FROM custom_requests')), false);
});
test('verified admin may read a customer request; verified customer reads own request', async () => {
    for (const actor of [owner, admin]) { const f = fixture(); const r = await f.run(actor); assert.equal(r.classification, 'v2'); assert.equal(r.phase, 'awaiting_samples'); assert.equal(r.progress.steps.length, 8); }
});
test('V2 response is public projection only; raw evidence/private contact/checkpoint never escape', async () => {
    const f = fixture(); const r = await f.run(); const serialized = JSON.stringify(r);
    for (const secret of ['PRIVATE_ADMIN_NOTE', 'PRIVATE_PHONE', 'workflow_json', 'system_principals_json', 'actor_user_id']) assert.equal(serialized.includes(secret), false);
    assert.equal(r.writesEnabled, false); assert.equal(r.featureEnabled, false); assert.deepEqual(r.allowedActions, ['READ_STATUS']);
});
test('legacy has no fabricated V2 phase/progress and preserves legacy path', async () => {
    const f = fixture('legacy'); const r = await f.run(); assert.equal(r.classification, 'legacy'); assert.equal(r.requiresReview, false); assert.equal(r.legacyAllowed, true); assert.equal(r.progress, null); assert.equal(r.phase, null);
});
test('old accepted/approved/confirmed statuses never enroll legacy in V2', async () => {
    for (const status of ['accepted', 'design_approved', 'quotation_confirmed', 'converted_to_order']) { const f = fixture('legacy'); f.config.request.status = status; const r = await f.run(); assert.equal(r.classification, 'legacy'); assert.equal(r.progress, null); }
});
test('activation needs_review is not a legacy fallback', async () => {
    const f = fixture(); f.config.access = { mode: 'needs_review' }; const r = await f.run(); assert.equal(r.classification, 'requiresReview'); assert.equal(r.legacyAllowed, false); assert.equal(r.progress, null);
});
test('inconsistent legacy data blocks hints instead of changing existing requests', async () => {
    const f = fixture('legacy'); f.config.loaded.requiresReview = true; const before = structuredClone(f.config.request); const r = await f.run(); assert.equal(r.requiresReview, true); assert.equal(r.legacyAllowed, false); assert.deepEqual(f.config.request, before);
});
test('a missing audit column produces requiresReview', async () => {
    const f = fixture(); f.config.omitAuditColumn = true; const r = await f.run(); assert.equal(r.requiresReview, true); assert.deepEqual(r.reasonCodes, ['AUDIT_SCHEMA_UNAVAILABLE']);
});
test('wrong scalar/checkpoint revision cannot publish progress', async () => {
    const f = fixture(); f.config.registration = { ...f.config.registration, revision: 99 }; const r = await f.run(); assert.equal(r.progress, null); assert.equal(r.requiresReview, true);
});
test('missing or mismatched audit actor/request/revision requires review', async () => {
    for (const patch of [{ actor_user_id: 8 }, { custom_request_id: 2 }, { revision: 2 }]) { const f = fixture(); Object.assign(f.config.events[0], patch); const r = await f.run(); assert.equal(r.requiresReview, true); assert.equal(r.progress, null); }
    const f = fixture(); f.config.events = []; assert.equal((await f.run()).requiresReview, true);
});
test('naive SQL timestamps require an explicitly supplied backend timezone', async () => {
    const f = fixture(); f.config.events[0].recorded_at = '2026-10-27 03:00:00.000'; assert.equal((await f.run()).requiresReview, true);
    assert.equal((await f.run(owner, { databaseTimeZone: '+00:00' })).classification, 'v2');
});
test('revision changed during read returns no stale progress', async () => {
    const f = fixture(); f.config.changeRevision = true; const r = await f.run(); assert.equal(r.requiresReview, true); assert.deepEqual(r.reasonCodes, ['DATA_CHANGED_DURING_READ']);
});
test('query errors are sanitized without falling back to legacy', async () => {
    const f = fixture(); f.config.queryError = true; await assert.rejects(f.run(), e => e.status === 503 && !e.message.includes('DO_NOT_LEAK'));
});
test('read executor rejects a future accidental write/locking query', async () => {
    const f = fixture(); f.dependencies.loadSnapshot = async executor => { await executor.execute('UPDATE custom_requests SET status=?', ['bad']); };
    await assert.rejects(f.run(), { status: 503, code: 'NON_READ_QUERY' }); assert.ok(f.calls.every(c => c.sql.startsWith('SELECT ')));
});
function choosing() {
    const f = fixture(); return machine.transition(f.state, { type: 'AI_SAMPLES_READY', payload: {}, expectedRevision: f.state.revision }, {
        actor: { id: 'TEST_DEMO_WORKER', role: 'system' }, at: NOW,
        batch: { id: 10, requestId: 1, origin: 'ai', status: 'ready', options: [11, 12, 13].map(id => ({ id, imageUrl: '/TEST_DEMO/NOT_REAL_AI_' + id + '.png' })) },
    });
}
test('customer choice hint does not grant shop approval or mutate the state', () => {
    const state = choosing(), before = structuredClone(state), hints = deriveWorkflowActions(state, owner);
    assert.ok(hints.some(h => h.event === 'SELECT_SAMPLE')); assert.equal(hints.some(h => h.event === 'SHOP_APPROVE_SAMPLE'), false); assert.ok(hints.every(h => h.enabled === false)); assert.deepEqual(state, before);
});
test('shop-review state allows admin sample decisions but not quotation before approval', () => {
    const state = choosing(); const selected = machine.transition(state, { type: 'SELECT_SAMPLE', payload: { sampleId: 11 }, expectedRevision: state.revision }, { actor: owner, at: NOW });
    const hints = deriveWorkflowActions(selected, admin); assert.ok(hints.some(h => h.event === 'SHOP_APPROVE_SAMPLE')); assert.equal(hints.some(h => h.event === 'SEND_QUOTATION'), false);
});
test('approved sample has quote input hint, while write permissions remain disabled', () => {
    let state = choosing(); state = machine.transition(state, { type: 'SELECT_SAMPLE', payload: { sampleId: 11 }, expectedRevision: state.revision }, { actor: owner, at: NOW });
    state = machine.transition(state, { type: 'SHOP_APPROVE_SAMPLE', payload: { sampleId: 11 }, expectedRevision: state.revision }, { actor: admin, at: NOW });
    const hint = deriveWorkflowActions(state, admin).find(h => h.event === 'SEND_QUOTATION'); assert.ok(hint); assert.equal(hint.requiresInput, true); assert.equal(hint.enabled, false);
});
test('another customer gets no state-machine action hints', () => { assert.deepEqual(deriveWorkflowActions(choosing(), { id: 8, role: 'customer' }), []); });
function controllerHarness(readStatus) {
    const sandbox = { module: { exports: {} }, require(name) {
        if (name === '../config/database') return { fakeExecutor: true };
        if (name === '../services/handmadeReadService') return { readHandmadeStatus: readStatus };
        throw Error('Unexpected dependency');
    } };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../src/controllers/handmadeReadController.js'), 'utf8'), sandbox);
    const res = { statusCode: 200, headers: {}, status(code) { this.statusCode = code; return this; }, set(k, v) { this.headers[k] = v; return this; }, json(body) { this.body = body; return this; } };
    return { handler: sandbox.module.exports.getReadStatus, res };
}
test('controller trusts only req.user/params, ignores spoofed body/query role, customer and checkpoint', async () => {
    let seen; const h = controllerHarness(async (_executor, options) => { seen = options; return { classification: 'legacy' }; });
    await h.handler({ params: { id: '1' }, user: owner, body: { role: 'admin', customer_id: 8, phase: 'completed' }, query: { databaseTimeZone: '+07:00', role: 'admin' } }, h.res);
    assert.equal(seen.actor, owner); assert.equal(seen.requestId, '1'); assert.equal(seen.databaseTimeZone, undefined); assert.equal(h.res.headers['Cache-Control'], 'no-store');
});
test('controller reports authentication errors and hides unexpected driver details', async () => {
    for (const error of [Object.assign(Error('Login required'), { status: 401, code: 'AUTH_REQUIRED' }), Error('PRIVATE_SQL_PASSWORD')]) {
        const h = controllerHarness(async () => { throw error; }); await h.handler({ params: { id: '1' } }, h.res);
        assert.equal(h.res.statusCode, error.status || 500); assert.equal(JSON.stringify(h.res.body).includes('PRIVATE_SQL_PASSWORD'), false);
    }
});
test('new GET routes use existing token/admin middleware; every legacy write route keeps its guard', () => {
    const routes = [], router = Object.fromEntries(['get', 'post', 'patch'].map(method => [method, (route, ...handlers) => routes.push({ method, route, handlers: handlers.map(h => h.name) })]));
    const named = name => Object.defineProperty(() => {}, 'name', { value: name });
    const exports = new Proxy({}, { get: (_target, key) => {
        if (key === 'createHandmadeAiGenerationQuota') return () => ({});
        if (key === 'createHandmadeAiQuotaStatusController' || key === 'createImageGenerationGate' || key === 'createHandmadeAiPreviewController') return () => named(key === 'createImageGenerationGate' ? 'createImageGenerationGate' : 'mockFactoryHandler');
        return named(key);
    } });
    const sandbox = { module: { exports: {} }, require(name) { return name === 'express' ? { Router: () => router } : exports; } };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../src/routes/customRequestRoutes.js'), 'utf8'), sandbox);
    assert.deepEqual(Array.from(routes.find(r => r.route === '/:id/workflow-status').handlers), ['verifyToken', 'getReadStatus']);
    assert.deepEqual(Array.from(routes.find(r => r.route === '/admin/:id/workflow-status').handlers), ['verifyToken', 'requireAdmin', 'getReadStatus']);
    for (const r of routes.filter(r => r.method !== 'get' && r.route !== '/' && r.route !== '/ai/analyze-idea' && !r.route.includes('/deposit-intents'))) assert.ok(r.handlers.includes(r.route === '/ai-design-previews' ? 'createImageGenerationGate' : (/ai-options|proposals/.test(r.route) ? 'inactiveWriteGuard' : 'legacyGuard')), r.route);
});
test('invalid executor fails closed without attempting a connection', async () => {
    const f = fixture(); await assert.rejects(createHandmadeReadService(f.dependencies)({ execute: 'not-a-function' }, { requestId: 1, actor: owner }), { status: 503, code: 'READ_UNAVAILABLE' });
});
