const express = require('express');
const { verifyToken } = require('../middleware/authMiddleware');
const { requireAdmin } = require('../middleware/adminMiddleware');
const { getMyLoyalty, redeemReward, adminOverview, adminCustomerDetail, saveReward, updateSettings } = require('../controllers/loyaltyController');

const router = express.Router();
router.get('/', verifyToken, getMyLoyalty);
router.post('/redemptions', verifyToken, redeemReward);
router.get('/admin/overview', verifyToken, requireAdmin, adminOverview);
router.get('/admin/customers/:id', verifyToken, requireAdmin, adminCustomerDetail);
router.post('/admin/rewards', verifyToken, requireAdmin, saveReward);
router.put('/admin/rewards/:id', verifyToken, requireAdmin, saveReward);
router.patch('/admin/settings/:environment', verifyToken, requireAdmin, updateSettings);

module.exports = router;
