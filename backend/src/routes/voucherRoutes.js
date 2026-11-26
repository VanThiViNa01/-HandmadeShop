const express = require('express');
const { verifyToken } = require('../middleware/authMiddleware');
const { requireAdmin } = require('../middleware/adminMiddleware');
const { publicList, adminList, adminUsageHistory, adminCreate, adminUpdate, adminSetStatus, validateForCheckout } = require('../controllers/voucherController');

const router = express.Router();
router.get('/public', publicList);
router.post('/validate', verifyToken, validateForCheckout);
router.get('/', verifyToken, requireAdmin, adminList);
router.get('/:id/usage', verifyToken, requireAdmin, adminUsageHistory);
router.post('/', verifyToken, requireAdmin, adminCreate);
router.put('/:id', verifyToken, requireAdmin, adminUpdate);
router.patch('/:id/status', verifyToken, requireAdmin, adminSetStatus);

module.exports = router;
