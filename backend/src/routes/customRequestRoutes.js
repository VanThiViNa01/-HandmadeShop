const express = require("express");
const {
    createCustomRequest,
    getMyCustomRequests,
    getMyCustomRequestDetail,
    getAdminCustomRequests,
    getAdminCustomRequestDetail,
    updateAdminCustomRequest,
    rejectAdminCustomRequest,
    cancelMyCustomRequest,
    createAdminQuotation,
    confirmQuotation,
    rejectQuotation,
    requestQuotationAdjustment,
    getRequestMessages,
    createRequestMessage
} = require("../controllers/customRequestController");
const { verifyToken } = require("../middleware/authMiddleware");
const { requireAdmin } = require("../middleware/adminMiddleware");
const { handleCustomRequestImagesUpload, handleOptionalAiReferenceUpload } = require("../middleware/uploadMiddleware");
const { createOrderFromCustomRequest } = require("../controllers/orderController");
const { handleDesignSampleUpload } = require('../middleware/uploadMiddleware');
const workflow = require('../controllers/handmadeWorkflowController');
const { getReadStatus, getReadDetail } = require('../controllers/handmadeReadController');
const { mountLegacyCombinedOfferRoutes } = require('./legacyCombinedOfferRoutes');
const { customerOnly, ideaRateLimit, analyzeHandmadeIdea } = require('../controllers/handmadeIdeaController');
const { createImageGenerationGate, createHandmadeAiPreviewController, createHandmadeAiQuotaStatusController } = require('../controllers/handmadeAiPreviewController');
const { createHandmadeAiGenerationQuota } = require('../services/handmadeAiGenerationQuota');
const depositIntent = require('../controllers/handmadeDepositIntentController');

const router = express.Router();

// Analysis is an authenticated, no-database-write endpoint; AI stays disabled unless explicitly configured.
router.post('/ai/analyze-idea', verifyToken, customerOnly, ideaRateLimit, analyzeHandmadeIdea);
const handmadeAiQuota = createHandmadeAiGenerationQuota();
router.get('/ai-design-previews/quota', verifyToken, customerOnly, createHandmadeAiQuotaStatusController({ quotaStore: handmadeAiQuota }));
router.post('/ai-design-previews', verifyToken, customerOnly, handleOptionalAiReferenceUpload, createImageGenerationGate({ quotaStore: handmadeAiQuota }), createHandmadeAiPreviewController());

router.get('/:id/workflow', verifyToken, workflow.getWorkflow);
router.get('/:id/workflow-status', verifyToken, getReadStatus);
router.get('/admin/:id/workflow-status', verifyToken, requireAdmin, getReadStatus);
router.get('/:id/workflow-detail', verifyToken, getReadDetail);
router.get('/admin/:id/workflow-detail', verifyToken, requireAdmin, getReadDetail);
router.post('/:id/ai-options', verifyToken, workflow.inactiveWriteGuard, workflow.generateAiOptions);
router.post('/:id/ai-options/:optionId/select', verifyToken, workflow.inactiveWriteGuard, workflow.selectAiOption);
router.post('/admin/:id/proposals', verifyToken, requireAdmin, workflow.inactiveWriteGuard, handleDesignSampleUpload, workflow.sendProposal);
router.post('/:id/proposals/:proposalId/confirm-order', verifyToken, workflow.inactiveWriteGuard, workflow.confirmAndOrder);
router.post('/:id/proposals/:proposalId/revision', verifyToken, workflow.inactiveWriteGuard, workflow.reviseProposal);

router.get("/admin/all", verifyToken, requireAdmin, getAdminCustomRequests);
router.get('/:id/deposit-intent-capability', verifyToken, depositIntent.capability);
router.get('/admin/:id/deposit-intent-capability', verifyToken, requireAdmin, depositIntent.capability);
router.get('/:id/deposit-intents/current', verifyToken, depositIntent.customerIntent);
router.post('/:id/deposit-intents', verifyToken, depositIntent.createCustomerIntent);
router.post('/:id/deposit-intents/report-transfer', verifyToken, depositIntent.reportTransfer);
router.get('/admin/:id/deposit-intent', verifyToken, requireAdmin, depositIntent.adminIntent);
router.post('/admin/deposit-intents/:intentId/confirm', verifyToken, requireAdmin, depositIntent.confirmDeposit);
router.post("/admin/:id/quotations", verifyToken, requireAdmin, workflow.legacyGuard, createAdminQuotation);
mountLegacyCombinedOfferRoutes(router);
router.post("/admin/:id/create-order", verifyToken, requireAdmin, workflow.legacyGuard, depositIntent.guardLegacyOrderCreation, createOrderFromCustomRequest);
router.get("/admin/:id", verifyToken, requireAdmin, getAdminCustomRequestDetail);
router.patch("/admin/:id/reject", verifyToken, requireAdmin, workflow.legacyGuard, rejectAdminCustomRequest);
router.patch("/admin/:id", verifyToken, requireAdmin, workflow.legacyGuard, updateAdminCustomRequest);
router.patch("/:requestId/quotations/:quotationId/confirm", verifyToken, workflow.legacyGuard, confirmQuotation);
router.post("/:requestId/quotations/:quotationId/reject", verifyToken, workflow.legacyGuard, rejectQuotation);
router.post("/:requestId/quotations/:quotationId/request-adjustment", verifyToken, workflow.legacyGuard, requestQuotationAdjustment);

router.post(
    "/",
    verifyToken,
    handleCustomRequestImagesUpload,
    createCustomRequest
);
router.get("/my", verifyToken, getMyCustomRequests);
router.get("/:id/messages", verifyToken, getRequestMessages);
router.post("/:id/messages", verifyToken, workflow.legacyGuard, createRequestMessage);
router.patch("/:id/cancel", verifyToken, workflow.legacyGuard, cancelMyCustomRequest);
router.get("/:id", verifyToken, getMyCustomRequestDetail);

module.exports = router;






