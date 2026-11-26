const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const activation = require('../src/services/handmadeActivation');
const NOW = '2026-10-25T05:00:00.000Z';
const owner = { id: 7, role: 'customer' };
const core = {
    users: ['id','role'], custom_requests: ['id','user_id','status','created_at'],
    custom_request_images: ['id','custom_request_id','image_url'],
    design_samples: ['id','custom_request_id','version','image_url','status'],
    design_revisions: ['id','design_sample_id','customer_id','content'],
    quotations: ['id','custom_request_id','unit_price','quantity','shipping_fee','total_amount','status','created_by','created_at'],
    orders: ['id','custom_request_id','user_id','subtotal','shipping_fee','total_amount','payment_method','payment_status','order_status','created_at'],
    order_items: ['id','order_id','product_id','product_name','price','quantity','subtotal'],
    payments: ['id','order_id','payment_method','amount','status','paid_at'],
};
const optional = {
    handmade_ai_batches: ['id','custom_request_id','status','created_at'],
    handmade_ai_options: ['id','batch_id','image_url','selected_at'],
    handmade_proposals: ['id','custom_request_id','quotation_id','design_sample_id','ai_option_id','order_id','status'],
    handmade_workflows: ['custom_request_id','customer_id','workflow_version','phase','revision','workflow_json','evidence_json','system_principals_json'],
};
function fixture({ tables = false, registered = false, env = {} } = {}) {
    const columns = { ...structuredClone(core), ...(tables || registered ? structuredClone(optional) : {}) };
    const request = { id: 1, user_id: 7, status: 'accepted', created_at: NOW };
    const workflow = { workflow_version: 2, origin: 'new_ai_request', custom_request_id: 1, customer_id: 7, initialized_at: NOW,
        phase: 'awaiting_samples', revision: 1, current_batch_id: null, selection_id: null, shop_decision_id: null, quotation_id: null, order_id: null };
    const registration = { custom_request_id: 1, customer_id: 7, workflow_version: 2, phase: 'awaiting_samples', revision: 1, workflow_json: workflow,
        evidence_json: { history: [{ revision: 1, type: 'SUBMIT_REQUEST', actor_id: 7, actor_role: 'customer', at: NOW }], ai_batches: [], selections: [], shop_decisions: [], quote_versions: [], quote_acceptances: [] }, system_principals_json: [] };
    const data = Object.fromEntries(Object.keys(columns).map(table => [table, []]));
    data.users = [owner, { id: 9, role: 'admin' }]; data.custom_requests = [request];
    if (registered) data.handmade_workflows = [registration];
    const calls = [];
    const executor = { async execute(sql, params = []) {
        calls.push({ sql, params });
        assert.match(sql, /^SELECT /); assert.doesNotMatch(sql, /;|FOR UPDATE|INTO OUTFILE/i);
        if (sql.includes('information_schema.TABLES')) return [Object.keys(columns).filter(name => params.includes(name)).map(TABLE_NAME => ({ TABLE_NAME, TABLE_TYPE: 'BASE TABLE' })), []];
        if (sql.includes('information_schema.COLUMNS')) return [Object.entries(columns).filter(([name]) => params.includes(name)).flatMap(([TABLE_NAME, fields]) => fields.map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME }))), []];
        const table = sql.match(/FROM [`]?([a-z_]+)/i)[1];
        assert.ok(columns[table], 'Never read absent table: ' + table);
        const key = table === 'users' || table === 'custom_requests' ? 'id' : ({ design_revisions: 'design_sample_id', payments: 'order_id', order_items: 'order_id', handmade_ai_options: 'batch_id' }[table] || 'custom_request_id');
        let rows = (data[table] || []).filter(row => params.map(String).includes(String(row[key])));
        if (table === 'custom_requests' && sql.includes('AND')) rows = rows.filter(row => String(row.user_id) === String(params[1]));
        if (table === 'handmade_workflows' && sql.includes('source_request_id')) rows = rows.map(row => ({ source_request_id: row.custom_request_id, source_customer_id: row.customer_id, workflow_payload: row.workflow_json, evidence_payload: row.evidence_json, system_principals_payload: row.system_principals_json }));
        return [rows, []];
    } };
    return { env, columns, request, registration, data, calls, executor, run: (actor = owner) => activation.resolveHandmadeAccess(executor, request, actor, { env }) };
}
function response() { return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }
function controller(f, env = {}) {
    const connection = { rollback: async () => {}, release() {}, execute: f.executor.execute };
    const sandbox = { module: { exports: {} }, process: { env }, console: { error() {} }, __dirname: path.resolve(__dirname, '../src/controllers'), require(name) {
        if (name === '../config/uploadRoot') return 'test-upload-root';
        if (name === '../config/database') return { execute: async (sql, params) => sql.startsWith('SELECT * FROM custom_requests') ? [[f.request]] : f.executor.execute(sql, params), getConnection: async () => connection };
        if (name === '../services/handmadeActivation') return { ...activation, resolveHandmadeAccess: (executor, request, actor) => activation.resolveHandmadeAccess(executor, request, actor, { env: f.env }) };
        if (name === '../services/paymentService') return { requirePaymentSchema: async () => {} };
        if (name === '../utils/handmadeWorkflow') return require('../src/utils/handmadeWorkflow');
        if (name === '../utils/imageValidation') return require('../src/utils/imageValidation');
        if (name === '../services/handmadeCloudflareImageService') return { createHandmadeCloudflareImageService: () => ({ generate: async () => ({ items: [] }) }), MAX_PROMPT_LENGTH: 2048 };
        return require(name);
    } };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../src/controllers/handmadeWorkflowController.js'), 'utf8'), sandbox);
    return sandbox.module.exports;
}
test('feature defaults OFF and only exact backend true is accepted', () => {
    for (const value of [undefined, '', 'false', 'TRUE', '1', 'yes', true]) assert.equal(activation.enabled({ HANDMADE_V2_ENABLED: value }), false);
    assert.equal(activation.enabled({ HANDMADE_V2_ENABLED: 'true' }), true);
});
test('missing optional tables preserve legacy and never query absent sources', async () => {
    const f = fixture(), r = await f.run(); assert.equal(r.mode, 'legacy'); assert.equal(r.legacy_allowed, true); assert.equal(r.ready, false); assert.equal(f.calls.length, 2);
});
test('all tables alone never activate V2 while feature OFF', async () => {
    const r = await fixture({ tables: true }).run(); assert.equal(r.mode, 'legacy'); assert.equal(r.writes_enabled, false);
});
test('feature ON and all tables still require a request registration', async () => {
    const r = await fixture({ tables: true, env: { HANDMADE_V2_ENABLED: 'true' } }).run(); assert.equal(r.mode, 'legacy'); assert.equal(r.ready, false);
});
test('legacy design/quotation/order statuses never imply AI selection or V2', async () => {
    for (const status of ['pending', 'accepted', 'design_approved', 'quotation_confirmed', 'converted_to_order']) {
        const f = fixture({ tables: true, env: { HANDMADE_V2_ENABLED: 'true' } }); f.request.status = status;
        f.data.design_samples = [{ id: 10, custom_request_id: 1, status: 'approved' }];
        f.data.quotations = [{ id: 20, custom_request_id: 1, status: 'confirmed' }]; f.data.orders = [{ id: 30, custom_request_id: 1, user_id: 7 }];
        const before = structuredClone(f.data); const r = await f.run(); assert.equal(r.mode, 'legacy'); assert.equal(r.legacy_allowed, true); assert.deepEqual(f.data, before);
    }
});
test('valid registration is verified by actual loader and adapter; feature ON does not release old writers', async () => {
    const f = fixture({ registered: true, env: { HANDMADE_V2_ENABLED: 'true' } }), r = await f.run();
    assert.equal(r.mode, 'v2'); assert.equal(r.registration_valid, true); assert.equal(r.feature_enabled, true);
    assert.equal(r.legacy_allowed, false); assert.equal(r.ready, false); assert.equal(r.writes_enabled, false);
    assert.ok(f.calls.some(call => call.sql.includes('FROM `users`')));
    assert.equal('snapshot' in r, false); assert.equal('workflow_json' in r, false);
});
test('registered V2 stays reserved from legacy even with feature OFF', async () => {
    const r = await fixture({ registered: true }).run(); assert.equal(r.mode, 'v2'); assert.equal(r.feature_enabled, false); assert.equal(r.legacy_allowed, false);
});
test('wrong owner, request, origin, version and scalar/checkpoint disagreements require review', async () => {
    for (const mutate of [f => f.registration.customer_id = 8, f => f.registration.workflow_version = 3,
        f => f.registration.workflow_json.custom_request_id = 2, f => f.registration.workflow_json.customer_id = 8,
        f => f.registration.workflow_json.workflow_version = 3, f => f.registration.workflow_json.origin = 'migrated_legacy',
        f => f.registration.revision = 2, f => f.registration.phase = 'shop_review', f => f.registration.workflow_json = '{broken',
        f => f.request.workflow_version = 1]) {
        const f = fixture({ registered: true }); mutate(f); const r = await f.run(); assert.equal(r.mode, 'needs_review'); assert.equal(r.legacy_allowed, false);
    }
});
test('missing schema, duplicate registration, absent/mismatched audit evidence are never a legacy fallback', async () => {
    for (const mutate of [f => delete f.columns.handmade_ai_options, f => f.columns.handmade_workflows.pop(),
        f => f.data.handmade_workflows.push(structuredClone(f.registration)), f => f.registration.evidence_json.history = [],
        f => f.registration.evidence_json.history[0].actor_id = 8]) {
        const f = fixture({ registered: true }); mutate(f); assert.equal((await f.run()).mode, 'needs_review');
    }
});
test('request marker without verified registration requires review, not automatic V2 or legacy', async () => {
    for (const tables of [false, true]) { const f = fixture({ tables }); f.request.workflow_version = 2; assert.equal((await f.run()).mode, 'needs_review'); }
});
test('old combined proposals or AI batches are quarantined without inventing a V2 registration', async () => {
    for (const table of ['handmade_proposals', 'handmade_ai_batches']) { const f = fixture({ tables: true }); f.data[table] = [{ id: 10, custom_request_id: 1 }]; const before = structuredClone(f.data); assert.equal((await f.run()).mode, 'needs_review'); assert.deepEqual(f.data, before); }
});
test('API ownership checks precede metadata and reject another customer', async () => {
    const f = fixture(); await assert.rejects(f.run({ id: 8, role: 'customer' }), { status: 404 }); assert.equal(f.calls.length, 0);
});
test('legacy middleware preserves old controls but never calls next for V2 (ON or OFF), ambiguous records or query errors', async () => {
    for (const kind of ['legacy', 'v2-off', 'v2-on', 'review', 'query-error']) {
        const f = fixture({ registered: kind.startsWith('v2'), env: { HANDMADE_V2_ENABLED: kind === 'v2-on' ? 'true' : 'false' } });
        if (kind === 'review') f.request.workflow_version = 2;
        if (kind === 'query-error') f.executor.execute = async () => { throw Object.assign(Error('DO_NOT_EXPOSE_PASSWORD'), { code: 'ER_FAKE' }); };
        const c = controller(f), res = response(); let next = 0;
        await c.legacyGuard({ params: { requestId: 1 }, user: owner, body: { workflow_version: 1 } }, res, () => { next++; });
        assert.equal(next, kind === 'legacy' ? 1 : 0); assert.equal(res.statusCode, kind === 'legacy' ? 200 : kind === 'query-error' ? 500 : 409);
        assert.equal(JSON.stringify(res.body || {}).includes('DO_NOT_EXPOSE_PASSWORD'), false);
    }
});
test('all old combined write controllers and pre-upload gate reject even with complete registration', async () => {
    const f = fixture({ registered: true });
        for (const method of ['sendProposal', 'confirmAndOrder', 'reviseProposal', 'generateAiOptions', 'selectAiOption', 'inactiveWriteGuard']) {
        // AI generation is independently disabled in this fixture; give it safe fake local settings to exercise its guard path.
        const sandboxEnv = method === 'generateAiOptions' ? { HANDMADE_AI_ENABLED: 'true', HANDMADE_AI_PROVIDER: 'cloudflare-workers-ai', HANDMADE_AI_QUOTA_APPROVED: 'true', CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'MOCK_ONLY_NOT_A_REAL_TOKEN' } : {};
        const c = controller(f, sandboxEnv);
        const res = response(); await c[method]({ params: { id: 1 }, user: owner, body: { workflow_version: 2, enabled: true } }, res);
        assert.equal(res.statusCode, 503, method);
    }
    assert.equal(f.calls.length, 0);
    assert.throws(() => activation.assertCombinedWriteAllowed(), { status: 503 });
});
test('workflow API exposes backend classification only, never enables AI from table existence', async () => {
    for (const registered of [false, true]) { const f = fixture({ tables: true, registered }), c = controller(f), res = response(); await c.getWorkflow({ params: { id: 1 }, user: owner }, res); assert.equal(res.statusCode, 200); assert.equal(res.body.data.mode, registered ? 'v2' : 'legacy'); assert.equal(res.body.data.ai_enabled, false); assert.equal(res.body.data.ready, false); }
});
function routes(filename) {
    const recorded = [], router = Object.fromEntries(['get','post','patch'].map(method => [method, (route, ...handlers) => recorded.push({ method, route, handlers })]));
    const named = name => Object.defineProperty(() => {}, 'name', { value: name });
    const modules = new Proxy({}, { get: (_, key) => {
        if (key === 'createHandmadeAiGenerationQuota') return () => ({});
        if (key === 'createHandmadeAiQuotaStatusController' || key === 'createImageGenerationGate' || key === 'createHandmadeAiPreviewController') return () => named(String(key));
        return named(key);
    } });
    const sandbox = { module: { exports: {} }, require(name) { if (name === 'express') return { Router: () => router }; return modules; } };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../src/routes', filename), 'utf8'), sandbox); return recorded;
}
test('every existing request mutation has a guard; creation remains legacy and new writes are gated before upload', () => {
    for (const file of ['customRequestRoutes.js','designSampleRoutes.js']) {
        for (const { method, route, handlers } of routes(file)) {
            // Text analysis is authenticated/rate-limited and does not mutate request state.
            if (method === 'get' || route === '/' || route === '/ai/analyze-idea' || route.includes('/deposit-intents')) continue;
            const names = handlers.map(h => h.name);
            const newWrite = /ai-options|proposals/.test(route);
            const guard = route === '/ai-design-previews' ? 'createImageGenerationGate' : (route === '/admin/:id/create-order' ? 'legacyGuard' : (newWrite ? 'inactiveWriteGuard' : 'legacyGuard'));
            assert.ok(names.includes(guard), file + ' ' + route);
            assert.ok(names.indexOf('verifyToken') < names.indexOf(guard));
            if (names.includes('handleDesignSampleUpload')) assert.ok(names.indexOf(guard) < names.indexOf('handleDesignSampleUpload'));
            assert.ok(names.indexOf(guard) < names.length - 1);
        }
    }
});
test('ordinary order routes are unchanged and never use Handmade activation middleware', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../src/routes/orderRoutes.js'), 'utf8');
    assert.doesNotMatch(source, /legacyGuard|inactiveWriteGuard|handmadeActivation/);
    for (const file of ['ordinaryCheckoutService.js','ordinaryTransferService.js']) assert.doesNotMatch(fs.readFileSync(path.resolve(__dirname, '../src/services', file), 'utf8'), /handmadeActivation|HANDMADE_V2_ENABLED/);
});
