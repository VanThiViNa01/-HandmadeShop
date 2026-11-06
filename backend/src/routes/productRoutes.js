const express = require("express");
const {
    getProducts,
    getAdminProducts,
    getProductById,
    addFavorite,
    removeFavorite,
    getFavorites,
    createProduct,
    updateProduct,
    uploadProductImage,
    deleteProduct,
    permanentDeleteProduct
} = require("../controllers/productController");
const { getProductReviews } = require("../controllers/reviewController");
const { verifyToken } = require("../middleware/authMiddleware");
const { requireAdmin } = require("../middleware/adminMiddleware");
const { handleProductImageUpload } = require("../middleware/uploadMiddleware");

const router = express.Router();

router.get("/", getProducts);
router.get("/favorites", verifyToken, getFavorites);
router.get("/admin-list", verifyToken, requireAdmin, getAdminProducts);
router.get("/:id/reviews", getProductReviews);
router.post("/:id/favorite", verifyToken, addFavorite);
router.delete("/:id/favorite", verifyToken, removeFavorite);
router.get("/:id", getProductById);
router.post("/upload-image", verifyToken, requireAdmin, handleProductImageUpload, uploadProductImage);
router.post("/", verifyToken, requireAdmin, createProduct);
router.put("/:id", verifyToken, requireAdmin, updateProduct);
router.delete("/:id/permanent", verifyToken, requireAdmin, permanentDeleteProduct);
router.delete("/:id", verifyToken, requireAdmin, deleteProduct);

module.exports = router;
