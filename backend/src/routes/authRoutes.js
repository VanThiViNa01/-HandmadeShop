const express = require("express");
const bcrypt = require('bcrypt');
const { register, login, getMe, createUpdateMe, adminTest } = require("../controllers/authController");
const { createPasswordResetController } = require('../controllers/passwordResetController');
const { createPasswordResetService } = require('../services/passwordResetService');
const { createPasswordResetMailer } = require('../services/passwordResetMailer');
const { createPasswordResetRateLimit } = require('../middleware/passwordResetRateLimit');
const db = require("../config/database");
const { verifyToken } = require("../middleware/authMiddleware");
const { requireAdmin } = require("../middleware/adminMiddleware");

const router = express.Router();
const passwordReset = createPasswordResetController({
    service: createPasswordResetService({
        db,
        mailer: createPasswordResetMailer(process.env),
        env: process.env,
        hashPassword: (password) => bcrypt.hash(password, 10),
    }),
});
const passwordResetRateLimit = createPasswordResetRateLimit();

router.post("/register", register);
router.post("/login", login);
router.post('/forgot-password', passwordResetRateLimit, passwordReset.requestOtp);
router.post('/verify-reset-otp', passwordResetRateLimit, passwordReset.verifyOtp);
router.post('/reset-password', passwordResetRateLimit, passwordReset.resetPassword);
router.get("/me", verifyToken, getMe);
router.patch("/me", verifyToken, createUpdateMe({ db }));
router.get("/admin-test", verifyToken, requireAdmin, adminTest);

module.exports = router;
