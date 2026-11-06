// Standalone TEST router only. NOT mounted by customRequestRoutes/server/app.
const express = require('express');
const { createHandmadeCreateHandler } = require('../controllers/handmadeCreateController');
const { createHandmadeDesignHandlers } = require('../controllers/handmadeDesignController');
const { verifyToken } = require('../middleware/authMiddleware');
const { requireAdmin } = require('../middleware/adminMiddleware');
function createHandmadeV2TestRouter({ authenticate = verifyToken, createRequest, designService } = {}) {
    const router = express.Router(), design = createHandmadeDesignHandlers({ service: designService });
    // Public generic DEMO artwork only; request-specific data still requires JWT/DB ownership.
    router.get('/v2/demo-assets/:name', design.demoAsset);
    router.post('/v2', authenticate, createHandmadeCreateHandler({ createRequest }));
    router.post('/v2/admin/:id/demo-batches', authenticate, requireAdmin, design.publishDemo);
    router.get('/v2/:id/options', authenticate, design.list);
    router.post('/v2/admin/:id/options/:optionId/approve', authenticate, requireAdmin, design.approve);
    router.post('/v2/:id/options/:optionId/select', authenticate, design.select);
    router.post('/v2/:id/adjustments', authenticate, design.adjust);
    router.post('/v2/admin/:id/quotations', authenticate, requireAdmin, design.sendQuote);
    router.get('/v2/:id/quotations', authenticate, design.list);
    router.post('/v2/:id/quotations/:quoteId/accept', authenticate, design.acceptQuote);
    router.post('/v2/:id/quotations/:quoteId/reject', authenticate, design.rejectQuote);
    return router;
}
module.exports = { createHandmadeV2TestRouter };
