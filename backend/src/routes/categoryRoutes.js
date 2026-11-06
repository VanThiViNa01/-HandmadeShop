const express = require("express");
const {
    getCategories,
    createCategory,
    updateCategory,
    uploadCategoryImage,
    deleteCategory,
    permanentDeleteCategory
} = require("../controllers/categoryController");
const { verifyToken } = require("../middleware/authMiddleware");
const { requireAdmin } = require("../middleware/adminMiddleware");
const { handleCategoryImageUpload } = require("../middleware/uploadMiddleware");

const router = express.Router();

router.get("/", getCategories);
router.post("/upload-image", verifyToken, requireAdmin, handleCategoryImageUpload, uploadCategoryImage);
router.post("/", verifyToken, requireAdmin, createCategory);
router.put("/:id", verifyToken, requireAdmin, updateCategory);
router.delete("/:id/permanent", verifyToken, requireAdmin, permanentDeleteCategory);
router.delete("/:id", verifyToken, requireAdmin, deleteCategory);

module.exports = router;
