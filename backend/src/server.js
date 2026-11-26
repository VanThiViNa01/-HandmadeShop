const express = require("express");
const cors = require("cors");
const path = require("path");
const sepayTestMode = process.env.SEPAY_TEST_MODE === '1';
if (!sepayTestMode) require("dotenv").config();
const localTransferSimulationDemo = process.env.NODE_ENV === 'development'
    && process.env.MANUAL_TRANSFER_SIMULATION === '1'
    && process.env.MANUAL_TRANSFER_SIMULATION_ENV === 'demo';
const serverBindHost = localTransferSimulationDemo
    ? '127.0.0.1'
    : process.env.HANDMADE_TEST_BIND_HOST || undefined;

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
const loyaltyRoutes = require('./routes/loyaltyRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const { createHandmadeAdminAiTestRoutes } = require('./routes/handmadeAdminAiTestRoutes');
const { createCombinedPoolOpener } = require("./services/handmadeCombinedConnection");
const { createCombinedRepository } = require("./repositories/handmadeCombinedRepository");
const { createCombinedRequestService } = require("./services/handmadeCombinedCreate");
const { createCombinedProductionRouter } = require("./routes/handmadeCombinedRoutes");
const { createCombinedSampleResolver } = require("./services/handmadeCombinedSamples");
const { handleCombinedDesignSamplesUpload, handleCombinedRequestImagesUpload } = require("./middleware/uploadMiddleware");

const app = express();
let sepayTestGuardVerified = false;
const sepayTestWebhookRoutes = sepayTestMode
    ? require('./routes/sepayWebhookRoutes').createSepayTestWebhookRoutes({
        db, isTestMode: true, isGuardVerified: () => sepayTestGuardVerified
    })
    : null;
const sepayLiveWebhookEnabled = !sepayTestMode
    && require('./services/sepayWebhookService').isSepayLiveWebhookEnabled(process.env);
const sepayLiveWebhookRoutes = sepayLiveWebhookEnabled
    ? require('./routes/sepayWebhookRoutes').createSepayLiveWebhookRoutes({ db })
    : null;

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
// The Test-only SePay webhook must capture signed bytes before the global JSON parser.
if (sepayTestWebhookRoutes) app.use('/api/webhooks/sepay', sepayTestWebhookRoutes);
// Live is mounted only when explicitly enabled and both Live credentials are valid.
if (sepayLiveWebhookRoutes) app.use('/api/webhooks/sepay', sepayLiveWebhookRoutes);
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
app.use('/api/loyalty', loyaltyRoutes);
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

async function startServer() {
    if (sepayTestMode) {
        await require('./config/sepayTestGuard').verifySepayTestPool(db);
        sepayTestGuardVerified = true;
    }
    return new Promise((resolve, reject) => {
        const server = app.listen(PORT, serverBindHost, () => {
            console.log(`Server đang chạy tại http://${serverBindHost || 'localhost'}:${PORT}`);
            resolve(server);
        });
        server.once('error', reject);
    });
}

if (sepayTestMode) {
    if (require.main === module) {
        startServer().catch(async (error) => {
            console.error(`SEPAY_TEST_STARTUP_BLOCKED: ${error?.code || 'PREFLIGHT_FAILED'}`);
            try { await db.end(); } catch { /* keep startup failure output sanitized */ }
            process.exitCode = 1;
        });
    }
} else {
    // Preserve the historical behavior for scripts that require server.js.
    app.listen(PORT, serverBindHost, () => {
        console.log(`Server đang chạy tại http://${serverBindHost || 'localhost'}:${PORT}`);
    });
}

module.exports = { app, startServer };
