// Phase 5D.2: isolated TEST database only. Never imported by the live server.
const crypto = require('node:crypto');
const machine = require('./handmadeStateMachine');
const { POLICY, sqlUtc } = require('./handmadeTimestampPolicy');
const { readHandmadeStatus } = require('./handmadeReadService');
const { validateIdentity } = require('../../scripts/verifyHandmadeTestInstance');
const { ROOT, openTestDb } = require('../../scripts/lib/handmadeTestDb');
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
function validateInput(actor, input, key) {
    if (!actor || !/^[1-9][0-9]*$/.test(String(actor.id))) throw fail(401, 'AUTH_REQUIRED', 'Bạn cần đăng nhập.');
    if (actor.role !== 'customer') throw fail(403, 'FORBIDDEN', 'Chỉ khách hàng được tạo yêu cầu.');
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['title', 'description'].includes(k))) throw fail(400, 'INVALID_INPUT', 'Chỉ gửi tiêu đề và mô tả.');
    const clean = (value, min, max) => typeof value === 'string' && value.trim().length >= min &&
        value.trim().length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) ? value.trim() : null;
    const title = clean(input.title, 3, 180), description = clean(input.description, 10, 5000);
    if (!title || !description) throw fail(400, 'INVALID_INPUT', 'Tiêu đề hoặc mô tả không hợp lệ.');
    if (typeof key !== 'string' || !/^[A-Za-z0-9:_-]{16,100}$/.test(key)) throw fail(400, 'INVALID_IDEMPOTENCY_KEY', 'Cần Idempotency-Key từ 16 đến 100 ký tự.');
    const hash = value => crypto.createHash('sha256').update(value).digest('hex');
    const keyHash = hash(JSON.stringify([String(actor.id), key]));
    return { title, description, inputHash: hash(JSON.stringify({ title, description })), keyHash, eventKey: 'CREATE5D2_' + keyHash, requestCode: 'TEST_5D2_' + keyHash.slice(0, 48) };
}
function createHandmadeRequestService({ openDb = openTestDb, clock = () => new Date() } = {}) {
    return async function createHandmadeRequest({ actor, input, idempotencyKey }) {
        const data = validateInput(actor, input, idempotencyKey); // Before any connection.
        const db = await openDb();
        const expected = { datadir: ROOT + '/data', basedir: ROOT + '/runtime', pid_file: ROOT + '/run/mariadb.pid', tmpdir: ROOT + '/tmp', log_error: ROOT + '/logs/mariadb-error.log' };
        let begun = false;
        const verify = async () => validateIdentity(await db.verify(), expected, 'handmade_shop_test');
        const write = async (sql, params = []) => { await verify(); return db.query(sql, params); };
        try {
            await verify();
            await write('START TRANSACTION'); begun = true;
            // One customer's create/retry operations serialize on this row, including first creation.
            const [users] = await db.query('SELECT id, role FROM users WHERE id = ? FOR UPDATE', [actor.id]);
            if (users.length !== 1 || String(users[0].id) !== String(actor.id) || users[0].role !== 'customer') throw fail(403, 'FORBIDDEN', 'Quyền tài khoản không phù hợp.');
            const [events] = await db.query('SELECT custom_request_id, customer_id, evidence_json FROM handmade_workflow_events WHERE event_key = ? LIMIT 2', [data.eventKey]);
            let requestId, replayed = false;
            if (events.length) {
                const event = events[0], proof = typeof event.evidence_json === 'string' ? JSON.parse(event.evidence_json) : event.evidence_json;
                if (events.length !== 1 || String(event.customer_id) !== String(actor.id) || proof.input_hash !== data.inputHash ||
                    proof.idempotency_hash !== data.keyHash || proof.timestamp_policy !== POLICY) throw fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã gửi lại không khớp nội dung ban đầu.');
                requestId = event.custom_request_id; replayed = true;
                const [requests] = await db.query('SELECT id FROM custom_requests WHERE id = ? AND user_id = ? FOR UPDATE', [requestId, actor.id]);
                if (requests.length !== 1) throw fail(409, 'DATA_REQUIRES_REVIEW', 'Liên kết yêu cầu cần kiểm tra.');
            } else {
                const at = clock().toISOString(), stamp = sqlUtc(at);
                const [inserted] = await write('INSERT INTO custom_requests (user_id, request_code, title, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    [actor.id, data.requestCode, 'TEST/DEMO ' + data.title, data.description, 'pending', stamp, stamp]);
                requestId = inserted.insertId;
                const actorContext = { id: actor.id, role: 'customer' };
                const state = machine.transition(machine.createState({ requestId, customerId: actor.id }),
                    { type: 'SUBMIT_REQUEST', payload: {}, expectedRevision: 0 }, { actor: actorContext, at });
                const workflow = { workflow_version: 2, origin: 'new_ai_request', custom_request_id: requestId, customer_id: actor.id,
                    initialized_at: at, timestamp_policy: POLICY, phase: state.phase, revision: state.revision,
                    current_batch_id: null, selection_id: null, shop_decision_id: null, quotation_id: null, order_id: null };
                const evidence = { history: state.history.map(h => ({ revision: h.revision, type: h.type, actor_id: h.by, actor_role: h.role, at: h.at })),
                    ai_batches: [], selections: [], shop_decisions: [], quote_versions: [], quote_acceptances: [] };
                await write('INSERT INTO handmade_workflows (custom_request_id, customer_id, workflow_version, origin, phase, revision, initialized_at, updated_at, workflow_json, evidence_json, system_principals_json) VALUES (?, ?, 2, ?, ?, ?, ?, ?, ?, ?, ?)',
                    [requestId, actor.id, 'new_ai_request', state.phase, state.revision, stamp, stamp, JSON.stringify(workflow), JSON.stringify(evidence), '[]']);
                await write('INSERT INTO handmade_workflow_events (custom_request_id, customer_id, revision, event_type, actor_kind, actor_user_id, system_actor_id, recorded_at, event_key, evidence_json) VALUES (?, ?, 1, ?, ?, ?, NULL, ?, ?, ?)',
                    [requestId, actor.id, 'SUBMIT_REQUEST', 'customer', actor.id, stamp, data.eventKey,
                        JSON.stringify({ test_demo: true, timestamp_policy: POLICY, at, input_hash: data.inputHash, idempotency_hash: data.keyHash })]);
            }
            const status = await readHandmadeStatus(db, { requestId, actor });
            if (status.classification !== 'v2' || status.requiresReview) throw fail(409, 'DATA_REQUIRES_REVIEW', 'Checkpoint hoặc bằng chứng cần kiểm tra.');
            await write('COMMIT'); begun = false;
            return { requestId: String(requestId), replayed, workflow: status, testDemo: true };
        } catch (error) {
            if (begun) { try { await write('ROLLBACK'); } catch { throw fail(503, 'ROLLBACK_UNCONFIRMED', 'Không xác minh được rollback; dừng và kiểm tra instance thử nghiệm.'); } }
            if ([400, 401, 403, 409, 503].includes(error.status)) throw error;
            throw fail(503, 'CREATE_UNAVAILABLE', 'Không thể tạo yêu cầu thử nghiệm lúc này.');
        } finally { await db.close(); }
    };
}
module.exports = { validateInput, createHandmadeRequestService };
