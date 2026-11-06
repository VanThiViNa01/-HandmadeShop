const db = require('../config/database');
const { readHandmadeStatus, readHandmadeDetail } = require('../services/handmadeReadService');

function createReadStatusHandler({ executor = db, readStatus = readHandmadeStatus, databaseTimeZone } = {}) {
    return async function getReadStatus(req, res) {
        res.set('Cache-Control', 'no-store');
        try {
            // No body/query/customer_id/role/checkpoint from the client is accepted.
            const data = await readStatus(executor, { requestId: req.params.id, actor: req.user, databaseTimeZone });
            res.set('Cache-Control', 'no-store');
            return res.json({ success: true, data });
        } catch (error) {
            const known = new Set([400, 401, 403, 404, 503]);
            const status = known.has(error.status) ? error.status : 500;
            return res.status(status).json({ success: false, code: status === 500 ? 'READ_FAILED' : error.code,
                message: status === 500 ? 'Không thể đọc trạng thái Handmade lúc này.' : error.message });
        }
    };
}
function createReadDetailHandler({ executor = db, readStatus = readHandmadeDetail } = {}) {
    // Prefer text protocol: mysql2 binary DATETIME may omit a zero fraction.
    // Keep the server's textual precision for the existing exact audit checks.
    const run = typeof executor === 'function' ? executor : typeof executor?.query === 'function'
        ? executor.query.bind(executor) : executor?.execute?.bind(executor);
    async function select(sql, params = []) {
        if (!run || typeof sql !== 'string' || !/^SELECT\s/i.test(sql)
            || /;|--|\/\*|\b(?:INTO|FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE)\b/i.test(sql)) {
            throw Object.assign(new Error('Không thể đọc trạng thái lúc này.'), { status: 503, code: 'NON_READ_QUERY' });
        }
        // Per-statement mysql2 decoding only. Do not alter pool/session timezone,
        // reinterpret driver-local Date objects, or relax UTC evidence checks.
        return run({ sql, dateStrings: true }, params);
    }
    return createReadStatusHandler({ executor: { execute: select, query: select }, readStatus });
}
module.exports = { createReadStatusHandler, createReadDetailHandler, getReadStatus: createReadStatusHandler(),
    getReadDetail: createReadDetailHandler() };
