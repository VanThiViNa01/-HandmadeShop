// Test runtime only; no import of the live database pool.
const { createHandmadeRequestService } = require('../services/handmadeCreateService');
function createHandmadeCreateHandler({ createRequest = createHandmadeRequestService() } = {}) {
    return async (req, res) => {
        try {
            const data = await createRequest({ actor: req.user, input: req.body, idempotencyKey: req.get('Idempotency-Key') });
            res.set('Cache-Control', 'no-store');
            return res.status(data.replayed ? 200 : 201).json({ success: true, data });
        } catch (error) {
            const status = [400, 401, 403, 409, 503].includes(error.status) ? error.status : 503;
            return res.status(status).json({ success: false, code: error.code || 'CREATE_UNAVAILABLE',
                message: status === 503 ? 'Không thể tạo yêu cầu thử nghiệm lúc này.' : error.message });
        }
    };
}
module.exports = { createHandmadeCreateHandler };
