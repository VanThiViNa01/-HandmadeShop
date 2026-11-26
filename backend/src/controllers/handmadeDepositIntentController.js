const db = require('../config/database');
const { createForUser, notifyAdmins } = require('../services/notificationService');
const { getPublicBankTransferQrConfig } = require('../services/bankTransferQrConfig');
const { createHandmadeDepositIntentService } = require('../services/handmadeDepositIntentService');

const service = createHandmadeDepositIntentService({ pool: db });
const safeMessage = (error) => error?.status ? error.message : 'Chưa thể xử lý khoản cọc lúc này.';
const isOperational = async () => service.enabledBy() && getPublicBankTransferQrConfig().mode === 'live' && await service.schemaReady();
const isSimulationSelected = () => {
    try { return service.simulationMode().selected; } catch { return false; }
};

const capability = async (_req, res) => {
    let enabled = false;
    let deliveryCoordinatesAvailable = false;
    try { enabled = await isOperational(); } catch { enabled = false; }
    try { deliveryCoordinatesAvailable = await service.coordinatesReady(); } catch { deliveryCoordinatesAvailable = false; }
    return res.set('Cache-Control', 'no-store').json({ success: true, data: {
        enabled, delivery_coordinates_available: deliveryCoordinatesAvailable,
        simulation_mode: enabled && isSimulationSelected(),
        qrConfig: enabled ? getPublicBankTransferQrConfig() : undefined,
    } });
};

const customerIntent = async (req, res) => {
    try {
        if (!(await isOperational())) return res.status(404).json({ success: false, code: 'DEPOSIT_FLOW_DISABLED' });
        if (req.user?.role !== 'customer') return res.status(403).json({ success: false, code: 'CUSTOMER_REQUIRED' });
        const simulationMode = service.simulationMode();
        const intent = await service.getCustomerIntent({ requestId: req.params.id, customerId: req.user.id });
        return res.set('Cache-Control', 'no-store').json({ success: true, data: {
            intent, qrConfig: getPublicBankTransferQrConfig(), simulation_mode: simulationMode.selected,
        } });
    } catch (error) {
        return res.status(error.status || 503).json({ success: false, code: error.code || 'DEPOSIT_FLOW_UNAVAILABLE', message: safeMessage(error) });
    }
};

const createCustomerIntent = async (req, res) => {
    try {
        if (!(await isOperational())) return res.status(404).json({ success: false, code: 'DEPOSIT_FLOW_DISABLED' });
        if (req.user?.role !== 'customer') return res.status(403).json({ success: false, code: 'CUSTOMER_REQUIRED' });
        const simulationMode = service.simulationMode();
        const result = await service.createOrGet({ requestId: req.params.id, customerId: req.user.id,
            quotationId: req.body?.quotation_id, body: req.body });
        if (!result.replayed && !simulationMode.selected) void notifyAdmins({ type: 'handmade_deposit_pending', title: 'Khoản cọc handmade cần đối soát',
            message: 'Khách đã tạo thông tin thanh toán cọc; chỉ xác nhận sau khi kiểm tra giao dịch ngân hàng.',
            targetUrl: `/admin/custom-requests/${req.params.id}`, dedupeKey: `deposit-intent:${result.intent.id}:created` });
        return res.status(result.replayed ? 200 : 201).set('Cache-Control', 'no-store').json({ success: true,
            data: { intent: result.intent, amounts: result.amounts, qrConfig: getPublicBankTransferQrConfig(),
                simulation_mode: simulationMode.selected, replayed: result.replayed } });
    } catch (error) {
        return res.status(error.status || 503).json({ success: false, code: error.code || 'DEPOSIT_FLOW_UNAVAILABLE', message: safeMessage(error) });
    }
};

const reportTransfer = async (req, res) => {
    try {
        if (!(await isOperational())) return res.status(404).json({ success: false, code: 'DEPOSIT_FLOW_DISABLED' });
        if (req.user?.role !== 'customer') return res.status(403).json({ success: false, code: 'CUSTOMER_REQUIRED' });
        const simulationMode = service.simulationMode();
        if (simulationMode.selected) {
            const result = await service.simulateAndCreateOrder({ requestId: req.params.id, customerId: req.user.id });
            return res.status(result.replayed ? 200 : 201).set('Cache-Control', 'no-store').json({ success: true,
                data: { reported: true, simulated: true, ...result } });
        }
        const intent = await service.getCustomerIntent({ requestId: req.params.id, customerId: req.user.id });
        if (intent?.status !== 'pending') return res.status(409).json({ success: false, code: 'DEPOSIT_NOT_PENDING', message: 'Chỉ có thể báo chuyển khoản cho khoản cọc đang chờ xác nhận.' });
        const notified = await notifyAdmins({ type: 'handmade_deposit_transfer_reported', title: 'Khách báo đã chuyển khoản cọc',
            message: 'Khách cho biết đã chuyển khoản cọc; cần đối soát với giao dịch ngân hàng. Hệ thống chưa xác nhận thanh toán.',
            targetUrl: `/admin/custom-requests/${req.params.id}`, dedupeKey: `deposit-intent:${intent.id}:transfer-reported` });
        if (!notified) return res.status(503).json({ success: false, code: 'NOTIFICATION_UNAVAILABLE', message: 'Chưa gửi được thông báo cho shop. Vui lòng thử lại sau.' });
        return res.set('Cache-Control', 'no-store').json({ success: true, data: { reported: true } });
    } catch (error) {
        return res.status(error.status || 503).json({ success: false, code: error.code || 'DEPOSIT_FLOW_UNAVAILABLE', message: safeMessage(error) });
    }
};

const adminIntent = async (req, res) => {
    try {
        if (!(await isOperational())) return res.status(404).json({ success: false, code: 'DEPOSIT_FLOW_DISABLED' });
        const intent = await service.getAdminIntent({ requestId: req.params.id });
        return res.set('Cache-Control', 'no-store').json({ success: true,
            data: { intent, simulation_mode: isSimulationSelected() } });
    } catch (error) {
        return res.status(error.status || 503).json({ success: false, code: error.code || 'DEPOSIT_FLOW_UNAVAILABLE', message: safeMessage(error) });
    }
};

const confirmDeposit = async (req, res) => {
    try {
        if (!(await isOperational())) return res.status(404).json({ success: false, code: 'DEPOSIT_FLOW_DISABLED' });
        if (req.user?.role !== 'admin') return res.status(403).json({ success: false, code: 'ADMIN_REQUIRED' });
        const result = await service.confirmAndCreateOrder({ intentId: req.params.intentId, adminId: req.user.id,
            amount: req.body?.amount, bankTransactionCode: req.body?.bank_transaction_code,
            confirmationKey: req.body?.confirmation_key });
        if (!result.replayed) {
            void createForUser({ userId: result.intent.customer_id, type: 'handmade_deposit_confirmed', title: 'Shop đã xác nhận tiền cọc',
                message: 'Khoản cọc đã được shop đối soát và xác nhận.', targetUrl: `/orders/${result.order.id}`,
                dedupeKey: `deposit-intent:${result.intent.id}:confirmed` });
            void createForUser({ userId: result.intent.customer_id, type: 'handmade_order_created', title: 'Đơn handmade đã được tạo',
                message: `Đơn ${result.order.order_code} đã sẵn sàng để theo dõi.`, targetUrl: `/orders/${result.order.id}`,
                dedupeKey: `handmade-order:${result.order.id}:created` });
            void notifyAdmins({ type: 'handmade_order_new', title: 'Đơn handmade đã tạo sau khi xác nhận cọc',
                message: `Đơn ${result.order.order_code} đã được tạo.`, targetUrl: `/admin/orders/${result.order.id}`,
                dedupeKey: `handmade-order:${result.order.id}:created` });
        }
        return res.status(result.replayed ? 200 : 201).set('Cache-Control', 'no-store').json({ success: true, data: result });
    } catch (error) {
        return res.status(error.status || 503).json({ success: false, code: error.code || 'DEPOSIT_FLOW_UNAVAILABLE', message: safeMessage(error) });
    }
};

const guardLegacyOrderCreation = async (_req, res, next) => {
    try {
        if (await isOperational()) {
            return res.status(409).json({ success: false, code: 'DEPOSIT_CONFIRMATION_REQUIRED',
                message: 'Luồng mới yêu cầu xác nhận tiền cọc trước khi tạo đơn hàng.' });
        }
        return next();
    } catch {
        // A failed readiness check keeps the existing legacy path untouched.
        return next();
    }
};

module.exports = { capability, customerIntent, createCustomerIntent, reportTransfer, adminIntent, confirmDeposit, guardLegacyOrderCreation, service };
