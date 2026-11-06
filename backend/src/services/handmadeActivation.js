/** Phase 5A: backend authority. SELECT-only classification; no V2 writer is released.
 * Creating tables, request status, body/query fields and frontend flags grant no rights.
 * Registration is inspected even with the feature OFF to prevent legacy API bypass.
 * Future registration writers must use the same request lock as legacy mutations;
 * none are enabled in this release. Do not expose raw loader evidence to clients.
 */
const { loadHandmadeSnapshot } = require('./handmadeReadLoader');
const TABLES = ['handmade_workflows', 'handmade_ai_batches', 'handmade_ai_options', 'handmade_proposals'];
const REGISTRATION_COLUMNS = ['custom_request_id', 'customer_id', 'workflow_version', 'phase', 'revision', 'workflow_json', 'evidence_json', 'system_principals_json'];
const error = (status, message) => Object.assign(new Error(message), { status });
const enabled = (env = process.env) => env.HANDMADE_V2_ENABLED === 'true';
const validId = value => ['number', 'string'].includes(typeof value) && /^[1-9][0-9]*$/.test(String(value)) && (typeof value !== 'number' || Number.isSafeInteger(value));
const sameId = (a, b) => validId(a) && validId(b) && String(a) === String(b);
const review = () => ({ mode: 'needs_review', legacy_allowed: false, ready: false, writes_enabled: false, ai_enabled: false, message: 'Yêu cầu cần kiểm tra nguồn gốc workflow; lịch sử được giữ nguyên, thao tác thay đổi đang khóa.' });
const legacy = () => ({ mode: 'legacy', legacy_allowed: true, ready: false, writes_enabled: false, ai_enabled: false, message: 'Yêu cầu tiếp tục theo quy trình cũ; lịch sử được giữ nguyên.' });
async function resolveHandmadeAccess(executor, request, actor, options = {}) {
    if (!request || !sameId(request.id, request.id) || !sameId(request.user_id, request.user_id)) return review();
    if (!actor || (actor.role !== 'admin' && (actor.role !== 'customer' || !sameId(actor.id, request.user_id)))) throw error(404, 'Không tìm thấy yêu cầu Handmade.');
    const [tableRows] = await executor.execute('SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?, ?, ?)', TABLES);
    const [columnRows] = await executor.execute('SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?, ?, ?)', TABLES);
    const tables = new Map(tableRows.map(row => [row.TABLE_NAME, row.TABLE_TYPE]));
    const columns = new Map(TABLES.map(name => [name, new Set(columnRows.filter(row => row.TABLE_NAME === name).map(row => row.COLUMN_NAME))]));
    const has = (table, fields) => tables.get(table) === 'BASE TABLE' && fields.every(field => columns.get(table).has(field));
    const marked = request.workflow_version != null && String(request.workflow_version) !== '1';
    if (tables.has('handmade_workflows')) {
        if (!has('handmade_workflows', REGISTRATION_COLUMNS)) return review();
        const [registrations] = await executor.execute('SELECT custom_request_id, customer_id, workflow_version, phase, revision, workflow_json FROM handmade_workflows WHERE custom_request_id = ? LIMIT 2', [request.id]);
        if (registrations.length > 1) return review();
        if (registrations.length === 1) {
            const registration = registrations[0];
            let checkpoint;
            try { checkpoint = typeof registration.workflow_json === 'string' ? JSON.parse(registration.workflow_json) : registration.workflow_json; } catch { return review(); }
            if (!sameId(registration.custom_request_id, request.id) || !sameId(registration.customer_id, request.user_id)
                || String(registration.workflow_version) !== '2' || !checkpoint || checkpoint.workflow_version !== 2
                || !sameId(checkpoint.custom_request_id, request.id) || !sameId(checkpoint.customer_id, request.user_id)
                || checkpoint.origin !== 'new_ai_request' || registration.phase !== checkpoint.phase
                || !['number', 'string'].includes(typeof registration.revision) || !/^(0|[1-9][0-9]*)$/.test(String(registration.revision))
                || !Number.isSafeInteger(Number(registration.revision)) || Number(registration.revision) < 0
                || Number(registration.revision) !== checkpoint.revision
                || (request.workflow_version != null && String(request.workflow_version) !== '2')
                || !has('handmade_ai_batches', ['id', 'custom_request_id', 'status', 'created_at'])
                || !has('handmade_ai_options', ['id', 'batch_id', 'image_url', 'selected_at'])
                || !has('handmade_proposals', ['id', 'custom_request_id', 'quotation_id', 'design_sample_id', 'ai_option_id', 'order_id', 'status'])) return review();
            const loaded = await loadHandmadeSnapshot(executor, { requestId: request.id, actor, v2Source: { table: 'handmade_workflows' }, databaseTimeZone: options.databaseTimeZone });
            if (loaded.status !== 'ok' || loaded.requiresReview || loaded.classification !== 'v2') return review();
            const featureEnabled = enabled(options.env);
            return { mode: 'v2', legacy_allowed: false, registration_valid: true, feature_enabled: featureEnabled,
                ready: false, writes_enabled: false, ai_enabled: false,
                message: featureEnabled ? 'Đăng ký V2 hợp lệ. API ghi V2 chưa được triển khai; yêu cầu tạm chỉ đọc.' : 'Yêu cầu thuộc V2, hiện đang tắt; không xử lý qua quy trình cũ.' };
        }
    }
    if (marked) return review();
    // Earlier combined AI/proposal rows are not V2 registrations. Quarantine for review.
    for (const table of ['handmade_proposals', 'handmade_ai_batches']) {
        if (!tables.has(table)) continue;
        if (!has(table, ['id', 'custom_request_id'])) return review();
        const [rows] = await executor.execute('SELECT id FROM ' + table + ' WHERE custom_request_id = ? LIMIT 1', [request.id]);
        if (rows.length) return review();
    }
    return legacy();
}
function assertCombinedWriteAllowed() {
    // Old combined handlers do not implement the approved V2 transitions. Flag is NOT a bypass.
    throw error(503, 'Handmade V2 chưa mở thao tác ghi. Quy trình mẫu–báo giá kết hợp cũ đang khóa để bảo vệ dữ liệu.');
}
module.exports = { enabled, resolveHandmadeAccess, assertCombinedWriteAllowed };
