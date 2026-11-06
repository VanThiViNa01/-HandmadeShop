const express = require("express");
const {
    getDashboardSummary,
    getCustomers,
    deleteCustomer
} = require("../controllers/dashboardController");
const { verifyToken } = require("../middleware/authMiddleware");
const { requireAdmin } = require("../middleware/adminMiddleware");

const router = express.Router();

router.get("/dashboard", verifyToken, requireAdmin, getDashboardSummary);
router.get("/customers", verifyToken, requireAdmin, getCustomers);
router.delete("/customers/:id", verifyToken, requireAdmin, deleteCustomer);

module.exports = router;



