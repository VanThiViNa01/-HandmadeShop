// 5D.1 only: real Express/JWT/read graph, SQL fixtures, in-memory HTTP transport.
// No mysql2, dotenv, application server, TCP listener, filesystem upload or AI.
require('./helpers/handmadeReadNoDatabaseGuard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const net = require('node:net');
const { Duplex } = require('node:stream');
const express = require('express');
const jwt = require('jsonwebtoken');
const machine = require('../src/services/handmadeStateMachine');
const { createHandmadeReadService, createHandmadeDetailReadService } = require('../src/services/handmadeReadService');
const { populateDetailFixture } = require('./helpers/handmadeDetailFixture');
const { resolveHandmadeAccess } = require('../src/services/handmadeActivation');
const { requireAdmin } = require('../src/middleware/adminMiddleware');
const NOW = '2026-10-27T03:00:00.000Z';
const TEST_SECRET = 'TEST_ONLY_READ_API_HARNESS_NOT_A_PRODUCTION_SECRET';
const owner = { id: 7, role: 'customer' }, other = { id: 8, role: 'customer' }, admin = { id: 9, role: 'admin' };
function loadSource(relative, dependencies, env = {}) {
    const sandbox = { module: { exports: {} }, __dirname: path.resolve(__dirname, '../src', path.dirname(relative)), console: { error() {} }, process: { env }, require(name) {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        throw Error('Unexpected dependency (no database/network fallback): ' + name);
    } };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../src', relative), 'utf8'), sandbox);
    return sandbox.module.exports;
}
const { verifyToken } = loadSource('middleware/authMiddleware.js', { jsonwebtoken: jwt }, { JWT_SECRET: TEST_SECRET });
const token = (actor, options = {}) => jwt.sign(actor, TEST_SECRET, { algorithm: 'HS256', expiresIn: '5m', ...options });
const fields = {
    users: ['id', 'role', 'full_name'], custom_requests: ['id', 'user_id', 'status', 'created_at', 'request_code', 'admin_note'],
    custom_request_images: ['id', 'custom_request_id', 'image_url'],
    design_samples: ['id', 'custom_request_id', 'version', 'image_url', 'status', 'created_by', 'created_at'],
    design_revisions: ['id', 'design_sample_id', 'customer_id', 'content'],
    quotations: ['id', 'custom_request_id', 'unit_price', 'quantity', 'shipping_fee', 'total_amount', 'status', 'created_by', 'created_at', 'confirmed_at'],
    orders: ['id', 'custom_request_id', 'user_id', 'subtotal', 'shipping_fee', 'total_amount', 'payment_method', 'payment_status', 'order_status', 'created_at'],
    order_items: ['id', 'order_id', 'product_id', 'product_name', 'price', 'quantity', 'subtotal'],
    payments: ['id', 'order_id', 'payment_method', 'amount', 'status', 'paid_at'],
    handmade_ai_batches: ['id', 'custom_request_id', 'status', 'created_at'],
    handmade_ai_options: ['id', 'batch_id', 'image_url', 'selected_at'],
    handmade_proposals: ['id', 'custom_request_id', 'quotation_id', 'design_sample_id', 'ai_option_id', 'order_id', 'status'],
    handmade_workflows: ['custom_request_id', 'customer_id', 'workflow_version', 'origin', 'phase', 'revision', 'workflow_json', 'evidence_json', 'system_principals_json'],
    handmade_workflow_events: ['id', 'custom_request_id', 'customer_id', 'revision', 'event_type', 'actor_kind', 'actor_user_id', 'system_actor_id', 'recorded_at', 'ai_option_id', 'selection_event_id'],
};
function fixture({ jsonObjects = false, detailPhase, feedback = true, corrupt, changeDuringDetail = false, expiresAt = null, driverDates = false, clock = () => new Date() } = {}) {
    const schema = structuredClone(fields);
    const rows = Object.fromEntries(Object.keys(fields).map(name => [name, []]));
    rows.users = [owner, other, admin].map(u => ({ ...u, full_name: 'TEST_DEMO_' + u.id, password: 'PRIVATE_HASH_MUST_NOT_ESCAPE', email: 'private@example.invalid' }));
    for (const [id, user_id] of [[1, 7], [2, 8], [3, 7], [4, 7], [5, 7]]) rows.custom_requests.push({ id, user_id, status: id === 3 ? 'quotation_confirmed' : 'pending', created_at: NOW, request_code: 'TEST_DEMO_' + id, admin_note: 'PRIVATE_ADMIN_NOTE', receiver_phone: 'PRIVATE_PHONE' });
    const encode = value => jsonObjects ? value : JSON.stringify(value);
    for (const id of [1, 2, 4, 5]) {
        const customerId = id === 2 ? 8 : 7;
        const state = machine.transition(machine.createState({ requestId: id, customerId }), { type: 'SUBMIT_REQUEST', payload: {}, expectedRevision: 0 }, { actor: { id: customerId, role: 'customer' }, at: NOW });
        const workflow = { workflow_version: 2, origin: 'new_ai_request', custom_request_id: id, customer_id: customerId, initialized_at: NOW, phase: state.phase, revision: state.revision, current_batch_id: null, selection_id: null, shop_decision_id: null, quotation_id: null, order_id: null };
        const evidence = { history: state.history.map(h => ({ revision: h.revision, type: h.type, actor_id: h.by, actor_role: h.role, at: h.at })), ai_batches: [], selections: [], shop_decisions: [], quote_versions: [], quote_acceptances: [] };
        rows.handmade_workflows.push({ custom_request_id: id, customer_id: customerId, workflow_version: 2, origin: 'new_ai_request', phase: state.phase, revision: id === 4 ? 99 : state.revision, workflow_json: encode(workflow), evidence_json: encode(evidence), system_principals_json: encode([]) });
        if (id !== 5) rows.handmade_workflow_events.push({ id: id * 100, custom_request_id: id, customer_id: customerId, revision: 1, event_type: 'SUBMIT_REQUEST', actor_kind: 'customer', actor_user_id: customerId, system_actor_id: null, recorded_at: NOW, ai_option_id: null, selection_event_id: null });
    }
    // Historical manual design/accepted quote is deliberately NOT a V2 registration.
    rows.design_samples = [{ id: 90, custom_request_id: 3, version: 1, image_url: '/TEST_DEMO/LEGACY_MANUAL.png', status: 'approved', created_by: 9, created_at: NOW }];
    rows.quotations = [{ id: 91, custom_request_id: 3, unit_price: '100000.00', quantity: 1, shipping_fee: '20000.00', total_amount: '120000.00', status: 'confirmed', created_by: 9, created_at: NOW, confirmed_at: NOW }];
    if (detailPhase) populateDetailFixture(rows, schema, { detailPhase, feedback, jsonObjects, expiresAt });
    corrupt?.(rows, schema);
    const calls = [], counters = { writes: 0, poolAttempts: 0, legacyCalls: 0 };
    async function execute(sql, params = []) {
        const dateStrings = typeof sql === 'object' && sql.dateStrings === true;
        if (typeof sql === 'object') { assert.equal(sql.dateStrings, true); sql = sql.sql; }
        calls.push({ sql, params, dateStrings });
        if (!/^SELECT\s/i.test(sql) || /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|INTO|LOCK)\b|;/i.test(sql)) { counters.writes++; throw Error('SQL_WRITES_DISABLED'); }
        if (sql.includes('information_schema.TABLES')) return [Object.keys(schema).filter(n => params.includes(n)).map(TABLE_NAME => ({ TABLE_NAME, TABLE_TYPE: 'BASE TABLE' })), []];
        if (sql.includes('information_schema.COLUMNS')) {
            const names = params.length ? params : Object.keys(schema).filter(name => sql.includes("'" + name + "'"));
            return [Object.entries(schema).filter(([name]) => names.includes(name)).flatMap(([TABLE_NAME, columns]) => columns.map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME }))), []];
        }
        const match = sql.match(/FROM\s+\x60?([a-z_]+)\x60?/i); assert.ok(match, 'Known SELECT table required');
        const table = match[1]; assert.ok(Object.hasOwn(rows, table), 'No unknown schema/table');
        const key = table === 'users' || table === 'custom_requests' ? 'id' : ({ handmade_ai_options: 'batch_id', design_revisions: 'design_sample_id', order_items: 'order_id', payments: 'order_id' }[table] || 'custom_request_id');
        let result = rows[table].filter(row => params.map(String).includes(String(row[key])));
        if (table === 'custom_requests' && /AND\s+\x60?user_id\x60?\s*=\s*\?/i.test(sql)) result = result.filter(row => String(row.user_id) === String(params[1]));
        if (table === 'handmade_ai_batches' && sql.includes('WHERE id = ? AND custom_request_id = ?')) result = result.filter(row => String(row.id) === String(params[0]) && String(row.custom_request_id) === String(params[1]));
        if (table === 'handmade_ai_options' && sql.includes('WHERE custom_request_id = ? AND batch_id = ?')) result = result.filter(row => String(row.custom_request_id) === String(params[0]) && String(row.batch_id) === String(params[1]));
        if (table === 'handmade_proposals' && sql.includes('AND quotation_id = ?')) result = result.filter(row => String(row.quotation_id) === String(params[1]));
        if (table === 'handmade_workflow_events') {
            const eventType = sql.match(/event_type = '([A-Z_]+)'/);
            if (eventType) result = result.filter(row => row.event_type === eventType[1]);
            if (sql.includes("event_type IN ('ACCEPT_QUOTATION','REJECT_QUOTATION')")) result = result.filter(row => ['ACCEPT_QUOTATION', 'REJECT_QUOTATION'].includes(row.event_type));
            if (sql.includes('AND revision = 1')) result = result.filter(row => row.revision === 1);
        }
        result = result.slice().sort((a, b) => Number(a.revision ?? a.id ?? 0) - Number(b.revision ?? b.id ?? 0));
        if (/LIMIT 2$/i.test(sql)) result = result.slice(0, 2);
        if (table === 'handmade_workflows' && sql.includes('source_request_id')) result = result.map(row => ({ source_request_id: row.custom_request_id, source_customer_id: row.customer_id, workflow_payload: row.workflow_json, evidence_payload: row.evidence_json, system_principals_payload: row.system_principals_json }));
        if (changeDuringDetail && table === 'handmade_proposals' && sql.includes('AND quotation_id = ?')) rows.handmade_workflows.find(w => w.custom_request_id === 1).revision++;
        const output = structuredClone(result);
        if (driverDates && !dateStrings) for (const row of output) for (const [key, value] of Object.entries(row)) {
            if (typeof value === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/.test(value)) row[key] = new Date(value.replace(' ', 'T') + '+07:00');
        }
        return [output, []];
    }
    const executor = { execute, query: execute, getConnection() { counters.poolAttempts++; throw Error('DATABASE_POOL_DISABLED'); } };
    const dependencies = { clock, resolveAccess: (db, request, actor, options) => resolveHandmadeAccess(db, request, actor, { ...options, env: {} }) };
    const readStatus = createHandmadeReadService(dependencies), readDetail = createHandmadeDetailReadService(dependencies);
    const rawReadController = loadSource('controllers/handmadeReadController.js', { '../config/database': executor, '../services/handmadeReadService': { readHandmadeStatus: readStatus, readHandmadeDetail: readDetail } });
    // VM functions return another realm's Promise; bridge only the test boundary.
    // Production CommonJS modules already share Express's native Promise realm.
    const readController = { ...rawReadController, getReadStatus: function getReadStatus(req, res, next) {
        return Promise.resolve(rawReadController.getReadStatus(req, res, next));
    }, getReadDetail: function getReadDetail(req, res, next) { return Promise.resolve(rawReadController.getReadDetail(req, res, next)); } };
    const unexpected = new Proxy({}, { get: (_target, name) => Object.defineProperty(() => { counters.legacyCalls++; throw Error('Unexpected legacy handler: ' + String(name)); }, 'name', { value: String(name) }) });
    const workflow = loadSource('controllers/handmadeWorkflowController.js', {
        'fs/promises': require('node:fs/promises'), path: require('node:path'), crypto: require('node:crypto'),
        '../config/uploadRoot': 'test-upload-root',
        '../utils/imageValidation': require('../src/utils/imageValidation'),
        '../services/handmadeCloudflareImageService': { createHandmadeCloudflareImageService: () => ({ generate: async () => ({ items: [] }) }), MAX_PROMPT_LENGTH: 2048 },
        '../config/database': executor, '../services/paymentService': { requirePaymentSchema() { throw Error('No payment operation allowed'); } },
        '../utils/handmadeWorkflow': require('../src/utils/handmadeWorkflow'), '../services/handmadeActivation': require('../src/services/handmadeActivation'),
    });
    const router = loadSource('routes/customRequestRoutes.js', {
        express, '../controllers/customRequestController': unexpected, '../middleware/authMiddleware': { verifyToken },
        '../middleware/adminMiddleware': { requireAdmin }, '../middleware/uploadMiddleware': unexpected,
        '../controllers/orderController': unexpected, '../controllers/handmadeWorkflowController': workflow,
        '../controllers/handmadeReadController': readController,
        './legacyCombinedOfferRoutes': { mountLegacyCombinedOfferRoutes() {} },
        '../controllers/handmadeIdeaController': { customerOnly: unexpected.customerOnly, ideaRateLimit: unexpected.ideaRateLimit, analyzeHandmadeIdea: unexpected.analyzeHandmadeIdea },
        '../controllers/handmadeAiPreviewController': {
            createImageGenerationGate: () => unexpected.imageGenerationGate,
            createHandmadeAiPreviewController: () => unexpected.handmadeAiPreview,
            createHandmadeAiQuotaStatusController: () => unexpected.handmadeAiQuotaStatus,
        },
        '../services/handmadeAiGenerationQuota': { createHandmadeAiGenerationQuota: () => ({}) },
        '../controllers/handmadeDepositIntentController': unexpected,
    });
    const app = express(); app.disable('x-powered-by'); app.use(express.json({ limit: '8kb' })); app.use('/api/custom-requests', router);
    app.use((_req, res) => res.status(404).json({ success: false, code: 'ROUTE_NOT_FOUND' }));
    app.use((_error, _req, res, _next) => res.status(500).json({ success: false, code: 'HARNESS_UNEXPECTED_ERROR' }));
    async function get(url, { actor = owner, authorization, body, headers = {} } = {}) {
        const originalConnect = net.Socket.prototype.connect, originalListen = net.Server.prototype.listen;
        let networkAttempts = 0, listenerAttempts = 0;
        net.Socket.prototype.connect = function () { networkAttempts++; throw Error('NETWORK_DISABLED_IN_HARNESS'); };
        net.Server.prototype.listen = function () { listenerAttempts++; throw Error('LISTEN_DISABLED_IN_HARNESS'); };
        try {
            const chunks = [];
            const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
            const req = new http.IncomingMessage(socket); req.method = 'GET'; req.url = url; req.httpVersion = '1.1'; req.httpVersionMajor = 1; req.httpVersionMinor = 1;
            req.headers = { host: 'harness.invalid', ...headers };
            if (authorization !== undefined) { if (authorization !== null) req.headers.authorization = authorization; }
            else if (actor) req.headers.authorization = 'Bearer ' + token(actor);
            const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
            if (payload) { req.headers['content-type'] = 'application/json'; req.headers['content-length'] = String(payload.length); }
            const res = new http.ServerResponse(req); res.assignSocket(socket);
            const result = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => { socket.destroy(); reject(Error('In-memory Express response timeout')); }, 5000);
                res.once('error', error => { clearTimeout(timer); reject(error); });
                res.once('finish', () => {
                    clearTimeout(timer);
                    try {
                        const raw = Buffer.concat(chunks).toString('utf8'), separator = raw.indexOf('\r\n\r\n');
                        assert.ok(separator >= 0, 'HTTP response headers present');
                        resolve({ status: res.statusCode, headers: res.getHeaders(), body: JSON.parse(raw.slice(separator + 4)) });
                    } catch (error) { reject(error); } finally { socket.destroy(); }
                });
                app.handle(req, res);
                // A real HTTP parser marks the message complete before emitting end.
                // Otherwise IncomingMessage auto-destroys the socket while async handlers await.
                if (payload) req.push(payload); req.complete = true; req.push(null);
            });
            assert.equal(networkAttempts, 0); assert.equal(listenerAttempts, 0); assert.equal(counters.writes, 0); assert.equal(counters.poolAttempts, 0); assert.equal(counters.legacyCalls, 0);
            return result;
        } finally { net.Socket.prototype.connect = originalConnect; net.Server.prototype.listen = originalListen; }
    }
    return { app, router, rows, calls, counters, workflow, readController, get };
}
const customerUrl = '/api/custom-requests/1/workflow-status';
const adminUrl = '/api/custom-requests/admin/1/workflow-status';
test('customer GET traverses real Express/JWT/controller/activation/loader/adapter and returns eight-step V2 progress', async () => {
    const h = fixture(), r = await h.get(customerUrl); assert.equal(r.status, 200); assert.equal(r.body.data.classification, 'v2'); assert.equal(r.body.data.phase, 'awaiting_samples'); assert.equal(r.body.data.progress.steps.length, 8); assert.equal(r.headers['cache-control'], 'no-store'); assert.ok(h.calls.length > 5);
});
test('customer cannot read the request owned by another customer', async () => {
    const h = fixture(), r = await h.get('/api/custom-requests/2/workflow-status'); assert.equal(r.status, 404); assert.equal(r.body.data, undefined);
});
test('second customer can read their own request', async () => {
    const r = await fixture().get('/api/custom-requests/2/workflow-status', { actor: other }); assert.equal(r.status, 200); assert.equal(r.body.data.request.id, '2');
});
test('missing, malformed, expired and incorrectly signed tokens are rejected before SQL', async () => {
    const expired = jwt.sign({ ...owner, exp: 1 }, TEST_SECRET, { algorithm: 'HS256' });
    const wrong = jwt.sign(owner, 'OTHER_TEST_ONLY_SECRET', { expiresIn: '5m' });
    for (const authorization of [null, 'Basic fake', 'Bearer invalid', 'Bearer ' + expired, 'Bearer ' + wrong]) { const h = fixture(), r = await h.get(customerUrl, { authorization }); assert.equal(r.status, 401); assert.equal(h.calls.length, 0); }
});
test('customer cannot access admin endpoint even with forged role/userId headers, query and JSON body', async () => {
    const h = fixture(), r = await h.get(adminUrl + '?role=admin&userId=9', { headers: { 'x-role': 'admin', 'x-user-id': '9' }, body: { role: 'admin', userId: 9, customer_id: 9 } }); assert.equal(r.status, 403); assert.equal(h.calls.length, 0);
});
test('valid admin reads through both endpoints with current database role verification', async () => {
    for (const url of [customerUrl, adminUrl]) { const h = fixture(), r = await h.get(url, { actor: admin }); assert.equal(r.status, 200); assert.equal(r.body.data.classification, 'v2'); assert.ok(h.calls.some(c => c.sql.includes('FROM users') && String(c.params[0]) === '9')); }
});
test('signed but stale/forged admin claim for a customer is rejected by backend users data', async () => {
    for (const url of [customerUrl, adminUrl]) { const h = fixture(), r = await h.get(url, { actor: { id: 7, role: 'admin' } }); assert.equal(r.status, 403); }
});
test('revoked admin token is rejected after the users role changes', async () => {
    const h = fixture(); h.rows.users.find(u => u.id === 9).role = 'customer'; const r = await h.get(adminUrl, { actor: admin }); assert.equal(r.status, 403);
});
test('client checkpoint/role/owner/feature flag cannot change the GET response or grant write access', async () => {
    const h = fixture(), before = structuredClone(h.rows); const r = await h.get(customerUrl + '?phase=completed&role=admin&workflow_version=2', { body: { phase: 'completed', role: 'admin', userId: 9, customer_id: 8, writesEnabled: true, workflow_json: { phase: 'completed' } } });
    assert.equal(r.status, 200); assert.equal(r.body.data.phase, 'awaiting_samples'); assert.equal(r.body.data.writesEnabled, false); assert.deepEqual(r.body.data.allowedActions, ['READ_STATUS']); assert.deepEqual(h.rows, before);
});
test('historical approved design and confirmed quotation remain legacy without fabricated V2 progress', async () => {
    for (const [url, actor] of [['/api/custom-requests/3/workflow-status', owner], ['/api/custom-requests/admin/3/workflow-status', admin]]) { const h = fixture(), before = structuredClone(h.rows); const r = await h.get(url, { actor }); assert.equal(r.status, 200); assert.equal(r.body.data.classification, 'legacy'); assert.equal(r.body.data.legacyAllowed, true); assert.equal(r.body.data.progress, null); assert.deepEqual(h.rows, before); }
});
test('registration inconsistency and missing audit return requiresReview, not a legacy fallback', async () => {
    for (const id of [4, 5]) { const r = await fixture().get('/api/custom-requests/' + id + '/workflow-status'); assert.equal(r.status, 200); assert.equal(r.body.data.classification, 'requiresReview'); assert.equal(r.body.data.progress, null); assert.equal(r.body.data.legacyAllowed, false); assert.equal(r.body.data.writesEnabled, false); }
});
test('missing request returns 404 on customer and admin routes', async () => {
    for (const [url, actor] of [['/api/custom-requests/999/workflow-status', owner], ['/api/custom-requests/admin/999/workflow-status', admin]]) assert.equal((await fixture().get(url, { actor })).status, 404);
});
test('missing or malformed request ID cannot become an unscoped read', async () => {
    for (const url of ['/api/custom-requests//workflow-status', '/api/custom-requests/admin//workflow-status']) { const h = fixture(); assert.equal((await h.get(url, { actor: admin })).status, 404); assert.equal(h.calls.length, 0); }
    const h = fixture(); assert.equal((await h.get('/api/custom-requests/1%20OR%201%3D1/workflow-status')).status, 400); assert.equal(h.calls.length, 0);
});
test('new GET routes precede generic detail routes and retain exact authentication/admin middleware', () => {
    const h = fixture(), routes = h.router.stack.filter(layer => layer.route).map(layer => layer.route);
    for (const [route, generic, handlers] of [['/:id/workflow-status', '/:id', [verifyToken, h.readController.getReadStatus]], ['/admin/:id/workflow-status', '/admin/:id', [verifyToken, requireAdmin, h.readController.getReadStatus]]]) {
        const index = routes.findIndex(r => r.path === route); assert.ok(index >= 0 && index < routes.findIndex(r => r.path === generic)); assert.equal(routes[index].methods.get, true); assert.deepEqual(routes[index].stack.map(layer => layer.handle), handlers);
    }
});
test('all existing POST/PATCH routes retain original legacy or inactive-write gates', () => {
    const h = fixture(), routes = h.router.stack.filter(layer => layer.route).map(layer => layer.route);
    for (const route of routes.filter(r => !r.methods.get && r.path !== '/')) {
        const handlers = route.stack.map(layer => layer.handle);
        if (route.path === '/ai/analyze-idea') { assert.equal(handlers[0], verifyToken); assert.ok(handlers.length >= 3); continue; }
        if (route.path.includes('/deposit-intents')) { assert.equal(handlers[0], verifyToken); assert.ok(handlers.length >= 2); continue; }
        const guard = route.path === '/ai-design-previews' ? h.router : (/ai-options|proposals/.test(route.path) ? h.workflow.inactiveWriteGuard : h.workflow.legacyGuard);
        assert.ok(route.path === '/ai-design-previews' ? handlers.length >= 4 : handlers.includes(guard), route.path);
    }
    const current = fs.readFileSync(path.resolve(__dirname, '../src/routes/customRequestRoutes.js'), 'utf8');
    const previous = fs.readFileSync(path.resolve(__dirname, '../../.code-safety/phase5d1-13d4889c/backend/src/routes/customRequestRoutes.js'), 'utf8');
    const routeBlocks = source => source.match(/router\.(?:get|post|patch)\s*\([\s\S]*?\);/g) || [];
    const normalize = block => block.replace(/\s+/g, '').replace('depositIntent.guardLegacyOrderCreation,', '');
    const baselineRoutes = routeBlocks(previous).filter(block => !/workflow(?:-status|-detail)?'/.test(block));
    const currentRoutes = new Set(routeBlocks(current).map(normalize));
    for (const block of baselineRoutes) assert.ok(currentRoutes.has(normalize(block)), `Legacy route changed: ${block.split(/[\r\n]/)[0]}`);
});
test('both GET endpoints stay SELECT-only, preserve fixture state and keep activation off', async () => {
    for (const [url, actor] of [[customerUrl, owner], [adminUrl, admin]]) { const h = fixture(), before = structuredClone(h.rows), r = await h.get(url, { actor }); assert.equal(r.status, 200); assert.ok(h.calls.every(c => /^SELECT\s/i.test(c.sql))); assert.equal(h.counters.writes, 0); assert.equal(h.counters.poolAttempts, 0); assert.deepEqual(h.rows, before); assert.equal(r.body.data.featureEnabled, false); assert.equal(r.body.data.writesEnabled, false); assert.ok(r.body.data.workflowActionHints.every(hint => hint.enabled === false)); }
});
test('JSON object results are supported without publishing internal checkpoint or actor data', async () => {
    const r = await fixture({ jsonObjects: true }).get(customerUrl); assert.equal(r.status, 200); assert.equal(r.body.data.classification, 'v2');
    const serialized = JSON.stringify(r.body); for (const secret of ['PRIVATE_HASH', 'PRIVATE_ADMIN_NOTE', 'PRIVATE_PHONE', 'private@example.invalid', 'workflow_json', 'system_principals_json']) assert.equal(serialized.includes(secret), false);
});

const detailUrl = '/api/custom-requests/1/workflow-detail';
const adminDetailUrl = '/api/custom-requests/admin/1/workflow-detail';
test('read harness blocks real database driver/config and network before use', () => {
    assert.throws(() => require('mysql2/promise'), /READ_TEST_DATABASE_IMPORT_BLOCKED/);
    assert.throws(() => require('../src/config/database'), /READ_TEST_DATABASE_IMPORT_BLOCKED/);
    assert.throws(() => net.connect(3306, '127.0.0.1'), /READ_TEST_NETWORK_BLOCKED/);
});
test('detail GET returns eight steps, stored DEMO samples, current selection, shop confirmation, feedback and exact quote', async () => {
    for (const [url, actor] of [[detailUrl, owner], [adminDetailUrl, admin]]) {
        const h = fixture({ detailPhase: 'quote_sent' }), before = structuredClone(h.rows), r = await h.get(url, { actor });
        assert.equal(r.status, 200); assert.equal(r.body.data.classification, 'v2', JSON.stringify(r.body));
        const { detail, progress } = r.body.data;
        assert.equal(progress.steps.length, 8); assert.equal(detail.options.length, 3);
        assert.equal(detail.selectedOptionId, '21'); assert.equal(detail.shopConfirmed, true);
        assert.equal(detail.shopDecision.decision, 'approved'); assert.equal(detail.confirmedSample.id, '21');
        assert.equal(detail.adjustments[0].reason, 'Đổi sang màu tím nhạt');
        assert.equal(detail.quotation.total, '240001.00'); assert.equal(detail.quotation.status, 'sent');
        assert.equal(detail.quotation.canAccept, undefined);
        for (const option of detail.options) {
            assert.equal(option.source, 'DEMO'); assert.match(option.imageUrl, /^data:image\/svg\+xml;base64,/);
            assert.match(Buffer.from(option.imageUrl.split(',')[1], 'base64').toString(), /DEMO/);
            assert.doesNotMatch(option.imageUrl, /\/api\/custom-requests\/v2\//);
        }
        assert.deepEqual(h.rows, before); assert.equal(h.counters.writes, 0); assert.equal(h.counters.poolAttempts, 0);
        assert.equal(r.body.data.writesEnabled, false); assert.equal(r.body.data.featureEnabled, false);
        assert.ok(r.body.data.workflowActionHints.every(a => a.enabled === false));
        assert.equal(r.headers['cache-control'], 'no-store');
        for (const secret of ['PRIVATE_ADMIN_NOTE', 'PRIVATE_PHONE', 'PRIVATE_HASH', 'workflow_json', 'system_principals_json']) assert.ok(!JSON.stringify(r.body).includes(secret));
    }
});
test('detail GET publishes accepted/rejected quote decisions without inferring an order or payment', async () => {
    for (const [phase, status] of [['quote_accepted', 'accepted'], ['rejected', 'rejected']]) {
        const r = await fixture({ detailPhase: phase, jsonObjects: true }).get(detailUrl);
        assert.equal(r.body.data.classification, 'v2', JSON.stringify(r.body));
        assert.equal(r.body.data.detail.quotation.status, status);
        assert.ok(r.body.data.detail.quotation.decidedAt);
        if (status === 'rejected') assert.equal(r.body.data.detail.quotation.rejectionReason, 'Chi phí chưa phù hợp');
        assert.equal(r.body.data.progress.amounts, null);
    }
});
test('detail GET projects remaining balance from authoritative payment amounts without double counting deposit or shipping', async () => {
    for (const [phase, expectedCollected, expectedRemaining] of [
        ['awaiting_deposit', '0.00', '240001.00'],
        ['awaiting_production', '105000.00', '135001.00'],
        ['awaiting_shipping', '240001.00', '0.00'],
    ]) {
        const r = await fixture({ detailPhase: phase }).get(detailUrl);
        assert.equal(r.status, 200); assert.equal(r.body.data.classification, 'v2', JSON.stringify(r.body));
        assert.ok(r.body.data.detail?.order, JSON.stringify(r.body));
        assert.equal(r.body.data.detail.order.collected, expectedCollected);
        assert.equal(r.body.data.detail.order.remaining, expectedRemaining);
    }
});
test('detail GET does not invent samples, selection, confirmation or quotation at earlier phases', async () => {
    for (const phase of ['awaiting_samples', 'choosing_sample', 'shop_review', 'shop_approved']) {
        const r = await fixture({ detailPhase: phase }).get(detailUrl);
        assert.equal(r.body.data.classification, 'v2', JSON.stringify(r.body));
        assert.equal(r.body.data.detail.quotation, null);
        assert.equal(r.body.data.detail.options.length, phase === 'awaiting_samples' ? 0 : 3);
        assert.equal(r.body.data.detail.selectedOptionId, ['awaiting_samples', 'choosing_sample'].includes(phase) ? null : '21');
        assert.equal(r.body.data.detail.shopConfirmed, phase === 'shop_approved');
    }
});
test('detail GET checks JWT, current DB role and ownership before any projection', async () => {
    for (const [url, args, status] of [
        [detailUrl, { authorization: null }, 401], [detailUrl, { authorization: 'Bearer invalid' }, 401],
        [detailUrl, { actor: other }, 404], [adminDetailUrl, { actor: owner }, 403],
        [adminDetailUrl, { actor: { id: 7, role: 'admin' } }, 403],
    ]) {
        const h = fixture({ detailPhase: 'quote_sent' }), r = await h.get(url, args);
        assert.equal(r.status, status); assert.equal(r.body.data, undefined);
        assert.ok(!h.calls.some(c => c.sql.includes('SELECT id, custom_request_id, status, provider')));
    }
});
test('detail GET keeps legacy response and ambiguous registrations free of V2 detail', async () => {
    for (const [id, classification] of [[3, 'legacy'], [4, 'requiresReview'], [5, 'requiresReview']]) {
        const h = fixture(), before = structuredClone(h.rows), r = await h.get(`/api/custom-requests/${id}/workflow-detail`);
        assert.equal(r.body.data.classification, classification); assert.equal(r.body.data.detail, undefined);
        assert.equal(r.body.data.progress, null); assert.equal(r.body.data.writesEnabled, false); assert.deepEqual(h.rows, before);
    }
});
test('detail GET fails closed on changed sample, feedback, quote evidence or missing schema', async () => {
    const corruptions = [
        rows => { rows.handmade_ai_options.find(o => o.id === 21).image_url = 'https://untrusted.invalid/tracker.svg'; },
        rows => { rows.handmade_ai_batches.find(b => b.id === 20).provider = 'UNVERIFIED'; },
        rows => { const row = rows.handmade_workflows.find(w => w.custom_request_id === 1); const e = JSON.parse(row.evidence_json); e.adjustments[0].reason = 'Tampered'; row.evidence_json = JSON.stringify(e); },
        rows => { rows.handmade_proposals[0].completion_days = 99; },
        rows => { const event = rows.handmade_workflow_events.find(e => e.event_type === 'SEND_QUOTATION'); const e = JSON.parse(event.evidence_json); e.proof.commercial.total = '1.00'; event.evidence_json = JSON.stringify(e); },
        (_rows, schema) => { schema.handmade_ai_options = schema.handmade_ai_options.filter(c => c !== 'mime_type'); },
        (_rows, schema) => { schema.handmade_workflow_events = schema.handmade_workflow_events.filter(c => c !== 'evidence_json'); },
    ];
    for (const corrupt of corruptions) {
        const r = await fixture({ detailPhase: 'quote_sent', corrupt }).get(detailUrl);
        assert.equal(r.status, 200); assert.equal(r.body.data.classification, 'requiresReview', JSON.stringify(r.body));
        assert.equal(r.body.data.detail, undefined); assert.equal(r.body.data.progress, null); assert.equal(r.body.data.writesEnabled, false);
    }
});
test('detail GET checks final revision after quotation SELECTs', async () => {
    const r = await fixture({ detailPhase: 'quote_sent', changeDuringDetail: true }).get(detailUrl);
    assert.equal(r.body.data.requiresReview, true); assert.deepEqual(r.body.data.reasonCodes, ['DATA_CHANGED_DURING_READ']);
    assert.equal(r.body.data.detail, undefined);
});
test('detail GET ignores client workflow, role, timezone and write activation hints', async () => {
    const r = await fixture({ detailPhase: 'quote_sent' }).get(detailUrl + '?role=admin&phase=completed&databaseTimeZone=+07:00', {
        body: { writesEnabled: true, featureEnabled: true, role: 'admin', customer_id: 8, detail: { quotation: { total: '1.00' } } },
    });
    assert.equal(r.body.data.phase, 'quote_sent'); assert.equal(r.body.data.detail.quotation.total, '240001.00');
    assert.equal(r.body.data.writesEnabled, false); assert.deepEqual(r.body.data.allowedActions, ['READ_STATUS']);
});

test('detail GET distinguishes a genuinely mismatched audit from a revision change during projection', async () => {
    const h = fixture({ detailPhase: 'quote_sent', corrupt(rows) {
        rows.handmade_workflow_events.find(e => e.event_type === 'SHOP_APPROVE_SAMPLE').actor_user_id = 8;
    } });
    const mismatch = await h.get(detailUrl);
    assert.equal(mismatch.body.data.requiresReview, true);
    assert.deepEqual(mismatch.body.data.reasonCodes, ['CHECKPOINT_AUDIT_MISMATCH']);
    const changed = await fixture({ detailPhase: 'quote_sent', changeDuringDetail: true }).get(detailUrl);
    assert.deepEqual(changed.body.data.reasonCodes, ['DATA_CHANGED_DURING_READ']);
    for (const r of [mismatch, changed]) {
        assert.equal(r.body.data.detail, undefined); assert.equal(r.body.data.writesEnabled, false);
        assert.deepEqual(r.body.data.allowedActions, ['READ_STATUS']);
    }
});
test('detail GET publishes shop rejection and revision request without fabricating approval or quotation', async () => {
    for (const [phase, decision, reason] of [
        ['sample_rejected', 'rejected', 'Mẫu chưa thể sản xuất'],
        ['shop_revision_requested', 'revision_requested', 'Cần điều chỉnh quai túi'],
    ]) for (const [url, actor] of [[detailUrl, owner], [adminDetailUrl, admin]]) {
        const h = fixture({ detailPhase: phase }), before = structuredClone(h.rows), r = await h.get(url, { actor });
        assert.equal(r.body.data.classification, 'v2', JSON.stringify(r.body));
        assert.equal(r.body.data.phase, phase); assert.equal(r.body.data.progress.steps.length, 8);
        assert.deepEqual(r.body.data.detail.shopDecision, { decision, sampleId: '21', at: '2026-10-27T03:00:05.000Z', reason });
        assert.equal(r.body.data.detail.shopConfirmed, false); assert.equal(r.body.data.detail.confirmedSample, null);
        assert.equal(r.body.data.detail.quotation, null); assert.equal(r.body.data.writesEnabled, false);
        assert.deepEqual(h.rows, before);
    }
});
test('detail GET preserves exact quote expiry boundary without accepting, rejecting or creating an order', async () => {
    const expiresAt = '2026-10-27T03:05:00.000Z';
    for (const [now, expired] of [['2026-10-27T03:04:59.999Z', false], [expiresAt, true], ['2026-10-27T03:05:00.001Z', true]]) {
        const h = fixture({ detailPhase: 'quote_sent', expiresAt, clock: () => new Date(now) }), before = structuredClone(h.rows);
        const r = await h.get(detailUrl);
        assert.equal(r.body.data.classification, 'v2', JSON.stringify(r.body));
        assert.equal(r.body.data.detail.quotation.expired, expired); assert.equal(r.body.data.detail.quotation.status, 'sent');
        assert.equal(r.body.data.detail.quotation.canAccept, undefined); assert.equal(r.body.data.progress.amounts, null);
        assert.equal(r.body.data.writesEnabled, false); assert.deepEqual(h.rows, before);
    }
    const accepted = await fixture({ detailPhase: 'quote_accepted', expiresAt, clock: () => new Date('2026-10-28T00:00:00.000Z') }).get(detailUrl);
    assert.equal(accepted.body.data.detail.quotation.status, 'accepted'); // Accepted while valid stays accepted.
    const late = await fixture({ detailPhase: 'quote_accepted', expiresAt: '2026-10-27T03:00:06.500Z' }).get(detailUrl);
    assert.equal(late.body.data.requiresReview, true); assert.equal(late.body.data.detail, undefined);
});
test('detail GET rejects foreign customers and revoked admins without running detail SELECTs', async () => {
    for (const [url, actor, status, revoke] of [[detailUrl, other, 404, false], [adminDetailUrl, admin, 403, true]]) {
        const h = fixture({ detailPhase: 'quote_sent' });
        if (revoke) h.rows.users.find(u => u.id === 9).role = 'customer';
        const r = await h.get(url, { actor });
        assert.equal(r.status, status); assert.equal(r.body.data, undefined);
        assert.ok(!h.calls.some(c => c.sql.includes('SELECT id, custom_request_id, status, provider')));
    }
});
test('detail GET rejects missing UTC proof and inconsistent current sample ownership', async () => {
    for (const corrupt of [
        rows => { const row = rows.handmade_workflows.find(w => w.custom_request_id === 1); const workflow = JSON.parse(row.workflow_json); workflow.timestamp_policy = 'UNVERIFIED'; row.workflow_json = JSON.stringify(workflow); },
        rows => { rows.handmade_ai_options.find(o => o.id === 21).custom_request_id = 2; },
        rows => { const row = rows.handmade_workflows.find(w => w.custom_request_id === 1); const proof = JSON.parse(row.evidence_json); proof.shop_decisions[0].selection_id = 999; row.evidence_json = JSON.stringify(proof); },
    ]) {
        const r = await fixture({ detailPhase: 'quote_sent', corrupt }).get(detailUrl);
        assert.equal(r.body.data.classification, 'requiresReview'); assert.equal(r.body.data.detail, undefined);
        assert.equal(r.body.data.writesEnabled, false); assert.deepEqual(r.body.data.allowedActions, ['READ_STATUS']);
    }
});
test('detail GET requests raw date strings for every SELECT and leaves status/legacy decoding unchanged', async () => {
    for (const phase of ['quote_sent', 'quote_accepted', 'rejected']) {
        const h = fixture({ detailPhase: phase, driverDates: true }), r = await h.get(detailUrl);
        assert.equal(r.body.data.classification, 'v2', JSON.stringify(r.body));
        assert.ok(h.calls.length > 5 && h.calls.every(c => c.dateStrings));
    }
    const status = fixture({ detailPhase: 'quote_sent', driverDates: true });
    const r = await status.get(customerUrl);
    assert.equal(r.body.data.requiresReview, true); // Existing fail-closed behavior for driver-local Date.
    assert.ok(status.calls.every(c => !c.dateStrings));
    const legacy = await fixture({ driverDates: true }).get('/api/custom-requests/3/workflow-detail');
    assert.equal(legacy.body.data.classification, 'legacy'); assert.equal(legacy.body.data.detail, undefined);
});
test('detail controller uses query-local decoding only, preserves pool config and blocks writes/locks', async () => {
    const h = fixture(), calls = [], config = { timezone: '+07:00', dateStrings: false };
    const handler = h.readController.createReadDetailHandler({
        executor: { config, execute() { throw Error('Binary protocol not expected'); }, async query(options, params) { calls.push({ options, params }); return [[], []]; } },
        readStatus: async executor => {
            await executor.execute('SELECT id FROM users WHERE id = ?', [7]);
            await executor.query('SELECT id FROM custom_requests WHERE id = ?', [1]);
            for (const sql of ['UPDATE users SET role = ?', 'SELECT id FROM users FOR UPDATE', 'SELECT id FROM users; SELECT 1']) {
                await assert.rejects(executor.query(sql), e => e.code === 'NON_READ_QUERY');
            }
            return { classification: 'legacy' };
        },
    });
    const res = { set() {}, json(body) { this.body = body; } };
    await handler({ params: { id: '1' }, user: owner }, res);
    assert.equal(calls.length, 2); assert.ok(calls.every(c => c.options.dateStrings === true && /^SELECT /.test(c.options.sql)));
    assert.deepEqual(config, { timezone: '+07:00', dateStrings: false }); assert.equal(res.body.success, true);
});
