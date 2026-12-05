const express = require("express");
const cors = require("cors");
const path = require("path");
const crypto = require('node:crypto');
const fs = require('node:fs');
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
let activeHttpServer = null;
let shutdownStarted = false;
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
app.use('/api/webhooks/sepay', (req, res, next) => {
    if (!sepayTestMode && isLiveKillSwitchActive()) return res.status(404).json({ success: false });
    return next();
});
// The Test-only SePay webhook must capture signed bytes before the global JSON parser.
if (sepayTestWebhookRoutes) app.use('/api/webhooks/sepay', sepayTestWebhookRoutes);
// Live stays disabled unless its explicit mode, credentials, and mode-specific scope are valid.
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

function isLoopbackRequest(req) {
    const address = String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '');
    return address === '127.0.0.1' || address === '::1';
}

function isLiveKillSwitchActive() {
    const configuredPath = process.env.HANDMADE_SEPAY_LIVE_KILL_SWITCH_PATH;
    const localAppData = process.env.LOCALAPPDATA || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : '');
    const killSwitchPath = configuredPath || (localAppData ? path.join(localAppData, 'HandmadeShop', 'sepay-live.disabled') : '');
    if (!killSwitchPath) return false;
    try { return fs.existsSync(killSwitchPath); } catch { return true; }
}

function getRuntimeControlToken() {
    const fromEnvironment = process.env.HANDMADE_RUNTIME_CONTROL_TOKEN;
    if (typeof fromEnvironment === 'string' && /^[a-f0-9]{64}$/.test(fromEnvironment)) return fromEnvironment;
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return '';
    try {
        const statePath = path.join(localAppData, 'HandmadeShop', 'runtime-state.json');
        const stateText = fs.readFileSync(statePath, 'utf8').replace(/^\uFEFF/, '');
        const state = JSON.parse(stateText);
        return typeof state.controlToken === 'string' && /^[a-f0-9]{64}$/.test(state.controlToken)
            ? state.controlToken
            : '';
    } catch {
        return '';
    }
}

app.get('/api/internal/sepay-runtime-status', (req, res) => {
    if (!isLoopbackRequest(req)) return res.status(404).json({ success: false });
    res.set('Cache-Control', 'no-store');
    const secret = process.env.SEPAY_LIVE_WEBHOOK_SECRET;
    const account = process.env.SEPAY_LIVE_BANK_ACCOUNT_NUMBER;
    res.json({
        success: true,
        pid: process.pid,
        liveEnabled: process.env.SEPAY_LIVE_MODE === '1' && !isLiveKillSwitchActive(),
        liveConfigured: process.env.SEPAY_LIVE_MODE === '1',
        liveKillSwitchActive: isLiveKillSwitchActive(),
        testEnabled: sepayTestMode,
        liveWebhookMounted: Boolean(sepayLiveWebhookRoutes),
        testWebhookMounted: Boolean(sepayTestWebhookRoutes),
        secretConfigured: typeof secret === 'string' && secret.length >= 16,
        receivingAccountConfigured: typeof account === 'string' && /^\d{6,19}$/.test(account),
        paymentScope: process.env.SEPAY_LIVE_PAYMENT_SCOPE || 'trial',
        handmadeEnabled: process.env.SEPAY_LIVE_HANDMADE_ENABLED === '1',
        handmadeScope: process.env.SEPAY_LIVE_HANDMADE_SCOPE || 'trial',
        shutdownControlReady: Boolean(getRuntimeControlToken()),
    });
});

app.post('/api/internal/runtime/shutdown', (req, res) => {
    const expected = getRuntimeControlToken();
    const supplied = req.get('x-handmade-runtime-token') || '';
    const expectedBytes = Buffer.from(typeof expected === 'string' ? expected : '', 'utf8');
    const suppliedBytes = Buffer.from(supplied, 'utf8');
    const tokenMatches = expectedBytes.length >= 32
        && expectedBytes.length === suppliedBytes.length
        && crypto.timingSafeEqual(expectedBytes, suppliedBytes);
    expectedBytes.fill(0);
    suppliedBytes.fill(0);
    if (!isLoopbackRequest(req) || req.get('origin') || !tokenMatches || !activeHttpServer) {
        return res.status(404).json({ success: false });
    }
    if (shutdownStarted) return res.status(202).json({ success: true });
    shutdownStarted = true;
    res.status(202).json({ success: true });
    setImmediate(() => {
        activeHttpServer.close(() => {
            db.end().catch(() => {}).finally(() => process.exit(0));
        });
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
            activeHttpServer = server;
            console.log(`Server đang chạy tại http://${serverBindHost || 'localhost'}:${PORT}`);
            resolve(server);
        });
        server.once('error', reject);
    });
}

function installGracefulShutdown(server) {
    for (const signal of ['SIGINT', 'SIGTERM']) {
        process.once(signal, () => {
            if (shutdownStarted) return;
            shutdownStarted = true;
            const timeout = setTimeout(() => process.exit(1), 15000);
            if (typeof timeout.unref === 'function') timeout.unref();
            server.close(() => {
                db.end().catch(() => {}).finally(() => {
                    clearTimeout(timeout);
                    process.exit(0);
                });
            });
        });
    }
}

if (sepayTestMode) {
    if (require.main === module) {
        startServer().then(installGracefulShutdown).catch(async (error) => {
            console.error(`SEPAY_TEST_STARTUP_BLOCKED: ${error?.code || 'PREFLIGHT_FAILED'}`);
            try { await db.end(); } catch { /* keep startup failure output sanitized */ }
            process.exitCode = 1;
        });
    }
} else {
    // Preserve the historical behavior for scripts that require server.js.
    startServer().then((server) => {
        if (require.main === module) installGracefulShutdown(server);
    }).catch((error) => {
        console.error(`BACKEND_STARTUP_FAILED: ${error?.code || 'SERVER_LISTEN_FAILED'}`);
        process.exitCode = 1;
    });
}

module.exports = { app, startServer };
