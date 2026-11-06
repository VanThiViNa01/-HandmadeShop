// UTC policy is evidence on NEW V2 records, never a default for historical rows.
const POLICY = 'handmade_v2_utc_v1';
const decode = value => typeof value === 'string' ? JSON.parse(value) : value;
function sqlUtc(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(iso) ||
        !Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString() !== iso) throw new Error('Invalid UTC instant');
    return iso.replace('T', ' ').slice(0, -1);
}
function provesUtc(workflow, event, request, recordedAt) {
    try {
        const evidence = decode(event.evidence_json);
        return workflow.timestamp_policy === POLICY && evidence.timestamp_policy === POLICY &&
            workflow.workflow_version === 2 && workflow.origin === 'new_ai_request' &&
            String(workflow.custom_request_id) === String(request.id) &&
            String(workflow.customer_id) === String(request.user_id) &&
            String(event.custom_request_id) === String(request.id) &&
            String(event.customer_id) === String(request.user_id) &&
            event.event_type === 'SUBMIT_REQUEST' && Number(event.revision) === 1 &&
            event.actor_kind === 'customer' && String(event.actor_user_id) === String(request.user_id) &&
            event.system_actor_id == null && evidence.at === workflow.initialized_at &&
            recordedAt === sqlUtc(workflow.initialized_at);
    } catch { return false; }
}
// Compare explicit UTC SQL strings without inventing a timezone or discarding nonzero fractions.
function sameSqlInstant(a,b) {
 const canonical=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,3})?$/.test(v)?v.split('.')[0]+'.'+(v.split('.')[1]||'').padEnd(3,'0'):null;
 const left=canonical(a),right=canonical(b);return left!==null&&right!==null&&left===right;
}
async function resolveV2TimestampPolicy(executor, request) {
    const [columns] = await executor.execute("SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('handmade_workflows','handmade_workflow_events')");
    const required = {
        handmade_workflows: ['custom_request_id', 'customer_id', 'workflow_json', 'initialized_at'],
        handmade_workflow_events: ['custom_request_id', 'customer_id', 'event_type', 'revision', 'actor_kind', 'actor_user_id', 'system_actor_id', 'recorded_at', 'evidence_json'],
    };
    if (!Object.entries(required).every(([table, fields]) => fields.every(field => columns.some(c => c.TABLE_NAME === table && c.COLUMN_NAME === field)))) return {};
    const [registrations] = await executor.execute('SELECT workflow_json, initialized_at FROM handmade_workflows WHERE custom_request_id = ? AND customer_id = ? LIMIT 2', [request.id, request.user_id]);
    if (!registrations.length) return {};
    let workflow;
    try { workflow = decode(registrations[0].workflow_json); } catch { return { invalid: true }; }
    if (!workflow || !Object.hasOwn(workflow, 'timestamp_policy')) return {};
    if (registrations.length !== 1 || workflow.timestamp_policy !== POLICY) return { invalid: true };
    const [events] = await executor.execute('SELECT custom_request_id, customer_id, event_type, revision, actor_kind, actor_user_id, system_actor_id, recorded_at, evidence_json FROM handmade_workflow_events WHERE custom_request_id = ? AND revision = 1 LIMIT 2', [request.id]);
    // dateStrings is required on the isolated runtime. Never reinterpret a driver-local Date.
    try {
        if (events.length !== 1 || registrations[0].initialized_at !== sqlUtc(workflow.initialized_at) ||
            !sameSqlInstant(request.created_at, sqlUtc(workflow.initialized_at)) ||
            !provesUtc(workflow, events[0], request, events[0].recorded_at)) return { invalid: true };
    } catch { return { invalid: true }; }
    return { timezone: '+00:00', policy: POLICY };
}
module.exports = { POLICY, sqlUtc, provesUtc, resolveV2TimestampPolicy };
