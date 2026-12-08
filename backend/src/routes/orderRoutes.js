const express = require("express");
const {
    createOrder,
    createBuyNowOrder,
    confirmOrdinaryTransferPayment,
    selectPaymentMethodForMyOrder,
    confirmOrderPayment,
    getMyOrders,
    getMyOrderDetail,
    cancelMyOrder,
    requestCancelMyOrder,
    getAdminOrders,
    getAdminOrderDetail,
    getAdminSePayEvents,
    getPendingOrdinaryTransferReports,
    markOrdinaryTransferNotReceived,
    reportOrdinaryTransfer,
    reportHandmadeBalanceTransfer,
    resolveOrderCancelRequest,
    updateOrderStatus
} = require("../controllers/orderController");
const { verifyToken } = require("../middleware/authMiddleware");
const { requireAdmin } = require("../middleware/adminMiddleware");
const { getUnresolvedSePayEvents, markSePayEventAsPersonalTransfer } = require('../controllers/sepayEventReviewController');

const router = express.Router();

router.get("/admin/all", verifyToken, requireAdmin, getAdminOrders);
router.get('/admin/sepay-events/unresolved', verifyToken, requireAdmin, getUnresolvedSePayEvents);
router.patch('/admin/sepay-events/:eventId/personal-transfer', verifyToken, requireAdmin, markSePayEventAsPersonalTransfer);
router.get('/admin/transfer-reports', verifyToken, requireAdmin, getPendingOrdinaryTransferReports);
router.patch('/admin/transfer-reports/:reportId/not-received', verifyToken, requireAdmin, markOrdinaryTransferNotReceived);
router.get("/admin/:id/sepay-events", verifyToken, requireAdmin, getAdminSePayEvents);
router.get("/admin/:id", verifyToken, requireAdmin, getAdminOrderDetail);
router.patch("/admin/:id/status", verifyToken, requireAdmin, updateOrderStatus);
router.patch('/admin/:id/ordinary-transfer/confirm', verifyToken, requireAdmin, confirmOrdinaryTransferPayment);
router.patch("/admin/:id/payment/confirm", verifyToken, requireAdmin, confirmOrderPayment);
router.patch("/admin/:id/cancel-request", verifyToken, requireAdmin, resolveOrderCancelRequest);

router.post("/buy-now", verifyToken, createBuyNowOrder);
router.post("/", verifyToken, createOrder);
router.get("/", verifyToken, getMyOrders);
router.get("/:id", verifyToken, getMyOrderDetail);
router.post('/:id/transfer-report', verifyToken, reportOrdinaryTransfer);
router.post('/:id/handmade-balance/transfer-report', verifyToken, reportHandmadeBalanceTransfer);
router.patch("/:id/payment-method", verifyToken, selectPaymentMethodForMyOrder);
router.post("/:id/cancel-request", verifyToken, requestCancelMyOrder);
router.patch("/:id/cancel", verifyToken, cancelMyOrder);

module.exports = router;

