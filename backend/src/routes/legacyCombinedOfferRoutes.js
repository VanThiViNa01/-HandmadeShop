const { verifyToken } = require('../middleware/authMiddleware');
const { requireAdmin } = require('../middleware/adminMiddleware');
const { handleDesignSampleUpload } = require('../middleware/uploadMiddleware');
const { createLegacyCombinedOfferController } = require('../controllers/legacyCombinedOfferController');
const { createLegacyGuard } = require('../controllers/handmadeWorkflowController');

function mountLegacyCombinedOfferRoutes(router, {
  db,
  controller = createLegacyCombinedOfferController({ db }),
  authenticate = verifyToken,
  authorizeAdmin = requireAdmin,
  legacyGuard = createLegacyGuard({ db }),
  uploadDesignSample = handleDesignSampleUpload,
} = {}) {
  router.get('/admin/:id/combined-offer-capability', authenticate, authorizeAdmin, legacyGuard, controller.capability);
  router.post('/admin/:id/combined-offer', authenticate, authorizeAdmin, legacyGuard, uploadDesignSample, controller.sendOffer);
  router.post('/:id/combined-offers/:quotationId/:action', authenticate, legacyGuard, controller.decideOffer);
  return router;
}

module.exports = { mountLegacyCombinedOfferRoutes };
