const express = require("express");
const {
    getCart,
    addCartItem,
    updateCartItem,
    deleteCartItem,
    clearCart
} = require("../controllers/cartController");
const { verifyToken } = require("../middleware/authMiddleware");

const router = express.Router();

router.get("/", verifyToken, getCart);
router.post("/items", verifyToken, addCartItem);
router.put("/items/:id", verifyToken, updateCartItem);
router.delete("/items/:id", verifyToken, deleteCartItem);
router.delete("/", verifyToken, clearCart);

module.exports = router;
