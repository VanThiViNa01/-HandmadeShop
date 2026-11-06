const express = require('express');
const { verifyToken } = require('../middleware/authMiddleware');
const { requireAdmin } = require('../middleware/adminMiddleware');
const { handleAdminAiTestReferenceUpload } = require('../middleware/uploadMiddleware');
const { createHandmadeAdminAiTestController } = require('../controllers/handmadeAdminAiTestController');

function createHandmadeAdminAiTestRoutes({
    env = process.env,
    authenticate = verifyToken,
    authorizeAdmin = requireAdmin,
    upload = handleAdminAiTestReferenceUpload,
    controller = createHandmadeAdminAiTestController({ env }),
} = {}) {
    const router = express.Router();
    router.use(authenticate, authorizeAdmin);
    router.get('/capability', controller.capability);
    router.get('/saved', controller.savedPreviews);
    router.post('/saved', controller.savePreview);
    router.get('/saved/:savedId/images/:index', controller.savedImage);
    router.get('/:testId/images/:index', controller.image);
    router.post('/', (req, res, next) => {
        if (String(env.HANDMADE_AI_ADMIN_TEST_ENABLED || '').toLowerCase() !== 'true') {
            return res.status(404).json({ success: false, code: 'AI_ADMIN_TEST_DISABLED', message: 'Chế độ thử nghiệm AI đang tắt.' });
        }
        return next();
    }, upload, controller.create);
    return router;
}

module.exports = { createHandmadeAdminAiTestRoutes };
