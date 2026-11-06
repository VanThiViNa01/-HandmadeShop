const express = require("express");
const { createReview } = require("../controllers/reviewController");
const { verifyToken } = require("../middleware/authMiddleware");

const router = express.Router();

router.post("/", verifyToken, createReview);

module.exports = router;
