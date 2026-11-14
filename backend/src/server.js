const express = require("express");
const cors = require("cors");
const path = require("path");
require("dotenv").config();

const db = require("./config/database");
const authRoutes = require("./routes/authRoutes");
const addressRoutes = require("./routes/addressRoutes");
const cartRoutes = require("./routes/cartRoutes");
const categoryRoutes = require("./routes/categoryRoutes");
const customRequestRoutes = require("./routes/customRequestRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const designSampleRoutes = require("./routes/designSampleRoutes");
const orderRoutes = require("./routes/orderRoutes");
const productRoutes = require("./routes/productRoutes");
const recommendationRoutes = require("./routes/recommendationRoutes");
const reviewRoutes = require("./routes/reviewRoutes");
const voucherRoutes = require('./routes/voucherRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const { createHandmadeAdminAiTestRoutes } = require('./routes/handmadeAdminAiTestRoutes');
const { createCombinedPoolOpener } = require("./services/handmadeCombinedConnection");
const { createCombinedRepository } = require("./repositories/handmadeCombinedRepository");
const { createCombinedRequestService } = require("./services/handmadeCombinedCreate");
const { createCombinedProductionRouter } = require("./routes/handmadeCombinedRoutes");
const { createCombinedSampleResolver } = require("./services/handmadeCombinedSamples");
const { handleCombinedDesignSamplesUpload, handleCombinedRequestImagesUpload } = require("./middleware/uploadMiddleware");

const app = express();

// Uses the original shared pool; every lease verifies configured DB identity and uses UTC.
// The combined repository is mounted locked unless its explicit schema and production gates are approved.
const combinedUploadRoot = require("./config/uploadRoot");
const openCombinedDb = () => createCombinedPoolOpener({
    pool: db,
    expected: { host: process.env.DB_HOST || "localhost", port: Number(process.env.DB_PORT || 3306), database: process.env.DB_NAME }
})();
const combinedRepository = createCombinedRepository({ env: process.env, openDb: openCombinedDb, uploadRoot: combinedUploadRoot });
const combinedCreateRequest = createCombinedRequestService({ env: process.env, openDb: openCombinedDb, uploadRoot: combinedUploadRoot });
const combinedRouter = createCombinedProductionRouter({
    env: process.env, repository: combinedRepository, resolveSamples: createCombinedSampleResolver({ uploadRoot: combinedUploadRoot }),
    upload: handleCombinedDesignSamplesUpload, createRequest: combinedCreateRequest, requestUpload: handleCombinedRequestImagesUpload
});

app.use(cors());
app.use(express.json());
app.use("/uploads", express.static(require("./config/uploadRoot")));

app.use("/api/auth", authRoutes);
app.use("/api/addresses", addressRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/categories", categoryRoutes);
// Mount combined P1 paths before the legacy /:id routes; the P1 gate is OFF by default.
app.use("/api/custom-requests", combinedRouter);
app.use("/api/custom-requests", customRequestRoutes);
app.use("/api/custom-requests", designSampleRoutes);
app.use("/api/admin", dashboardRoutes);
app.use("/api/orders", orderRoutes);
app.use('/api/vouchers', voucherRoutes);
app.use("/api/products", productRoutes);
app.use("/api/recommendations", recommendationRoutes());
app.use("/api/reviews", reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admin/ai-image-tests', createHandmadeAdminAiTestRoutes());

// Kiểm tra Backend
app.get("/", (req, res) => {
    res.json({
        message: "Backend Handmade Shop đang hoạt động"
    });
});

// Kiểm tra kết nối MySQL
app.get("/api/test-db", async (req, res) => {
    try {
        const connection = await db.getConnection();

        connection.release();

        res.json({
            success: true,
            message: "Kết nối MySQL/MariaDB thành công"
        });
    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Kết nối cơ sở dữ liệu thất bại",
            error: error.message
        });
    }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, process.env.HANDMADE_TEST_BIND_HOST || undefined, () => {
    console.log(`Server đang chạy tại http://localhost:${PORT}`);
});
