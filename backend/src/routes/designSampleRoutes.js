const express = require("express");
const {
    getDesignSamples,
    createDesignSample,
    approveDesignSample,
    requestDesignRevision
} = require("../controllers/designSampleController");
const { verifyToken } = require("../middleware/authMiddleware");
const { requireAdmin } = require("../middleware/adminMiddleware");
const { handleDesignSampleUpload } = require("../middleware/uploadMiddleware");
const { legacyGuard } = require('../controllers/handmadeWorkflowController');

const router = express.Router();

router.get("/:id/design-samples", verifyToken, getDesignSamples);
router.post(
    "/admin/:id/design-samples",
    verifyToken,
    requireAdmin,
    legacyGuard,
    handleDesignSampleUpload,
    createDesignSample
);
router.post("/:id/design-samples/:sampleId/approve", verifyToken, legacyGuard, approveDesignSample);
router.post("/:id/design-samples/:sampleId/revision", verifyToken, legacyGuard, requestDesignRevision);

module.exports = router;
