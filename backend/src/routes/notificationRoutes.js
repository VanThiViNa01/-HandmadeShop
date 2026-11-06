const express = require('express');
const { verifyToken } = require('../middleware/authMiddleware');
const controller = require('../controllers/notificationController');

const router = express.Router();
router.use(verifyToken);
router.get('/', controller.list);
router.patch('/read-all', controller.markAllRead);
router.patch('/:id/read', controller.markRead);

module.exports = router;
