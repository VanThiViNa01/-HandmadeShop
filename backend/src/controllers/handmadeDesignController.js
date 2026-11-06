const { createHandmadeDesignService } = require('../services/handmadeDesignService');
const { asset } = require('../services/handmadeDemoCatalog');
function createHandmadeDesignHandlers({ service = createHandmadeDesignService() } = {}) {
    const handler = method => async (req, res) => {
        try {
            const input = ['select','approve'].includes(method) ? { ...req.body, optionId: req.params.optionId } : ['acceptQuote','rejectQuote'].includes(method) ? { ...req.body, quoteId: req.params.quoteId } : req.body;
            const data = await service[method]({ actor: req.user, requestId: req.params.id, input, idempotencyKey: req.get('Idempotency-Key') });
            res.set('Cache-Control', 'no-store');
            return res.json({ success: true, data });
        } catch (error) {
            const status = [400,401,403,404,409,503].includes(error.status) ? error.status : 503;
            return res.status(status).json({ success: false, code: error.code || 'DESIGN_UNAVAILABLE',
                message: status === 503 ? 'Không thể xử lý mẫu thử nghiệm lúc này.' : error.message });
        }
    };
    return { list: handler('list'), publishDemo: handler('publishDemo'), select: handler('select'), adjust: handler('adjust'), approve: handler('approve'), sendQuote: handler('sendQuote'), acceptQuote: handler('acceptQuote'), rejectQuote: handler('rejectQuote'),
        demoAsset(req, res) {
            const found = asset(req.params.name);
            if (!found) return res.status(404).json({ success: false, code: 'NOT_FOUND' });
            res.set('Cache-Control', 'public, max-age=3600');
            return res.type('image/svg+xml').send(found.content);
        } };
}
module.exports = { createHandmadeDesignHandlers };
