const express = require("express");
const { register, login, getMe, adminTest } = require("../controllers/authController");
const { verifyToken } = require("../middleware/authMiddleware");
const { requireAdmin } = require("../middleware/adminMiddleware");

const router = express.Router();

router.post("/register", register);
router.post("/login", login);
router.get("/me", verifyToken, getMe);
router.get("/admin-test", verifyToken, requireAdmin, adminTest);

module.exports = router;
