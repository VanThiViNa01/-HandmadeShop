const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadCancellationController(db) {
    let source = fs.readFileSync(path.join(__dirname, '../../src/controllers/orderController.js'), 'utf8');
    // Replace only the unrelated response projection. Cancellation SQL and decisions run unchanged.
    const start = source.indexOf('const getOrderDetailById = async');
    const end = source.indexOf('const normalizeCartItemIds', start);
    if (start < 0 || end < 0) throw new Error('Controller projection boundary not found');
    source = source.slice(0, start) + `const getOrderDetailById = async (id) => {
        const [rows] = await db.execute('SELECT * FROM orders WHERE id = ?', [id]); return rows[0];
    };\n` + source.slice(end);
    const sandbox = { module: { exports: {} }, console: { error() {} }, require: (name) => {
        if (name === '../services/ordinaryCheckoutService') return require('../../src/services/ordinaryCheckoutService');
        if (name === '../config/database') return db;
        if (name === '../services/paymentService') return require('../../src/services/paymentService');
        if (name === '../services/notificationService') return { createForUser: async () => false, notifyAdmins: async () => false };
        if (name === '../services/loyaltyService') return { createLoyaltyService: () => ({ awardForCompletedOrder: async () => ({ awarded: false, points: 0 }), environment: () => 'demo' }), calculateEarnedPoints: () => 0 };
        if (name === '../services/bankTransferQrConfig') return { getPublicBankTransferQrConfig: () => ({ mode: 'demo' }) };
        if (name === '../services/voucherService') return { lockVoucherForOrder: async () => null, voucherOrderColumnsState: async () => null, voucherFeatureState: async () => ({}) };
        if (name === '../services/sepayProviderEventService') return { listSePayEventsForOrder: async () => [] };
        if (name === '../services/ordinaryTransferReportService') return { readLatestReport: async () => null, submitTransferReport: async () => ({}), submitHandmadeBalanceTransfer: async () => ({}), listPendingTransferReports: async () => [], markReportNotReceived: async () => ({}) };
        if (name === '../utils/handmadeOrderMoney') return require('../../src/utils/handmadeOrderMoney');
        if (name === '../utils/deliveryCoordinates') return require('../../src/utils/deliveryCoordinates');
        throw new Error(`Unexpected controller dependency: ${name}`);
    } };
    vm.runInNewContext(source, sandbox);
    return sandbox.module.exports;
}

const defaultOrder = (patch = {}) => ({ id: 32, user_id: 7, custom_request_id: 14, payment_status: 'pending', order_status: 'pending', cancel_request_status: 'none', ...patch });
const receipt = (patch = {}) => ({ id: 30, order_id: 32, amount: '24501.00', status: 'paid', ...patch });
const request = (body = {}, user = { id: 7, role: 'customer' }) => ({ params: { id: 32 }, body, user });
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

function memoryHarness({ order = defaultOrder(), payments = [], items = [{ product_id: 1, quantity: 2 }], failUpdate = false } = {}) {
    const store = { state: { order, payments, items, stock: 10, writes: 0 }, calls: [], tail: Promise.resolve() };
    const db = {
        async execute(sql, params) {
            if (sql === 'SELECT * FROM orders WHERE id = ?') return [[structuredClone(store.state.order)].filter((o) => o && String(o.id) === String(params[0]))];
            throw new Error(`Unexpected nontransaction query: ${sql}`);
        },
        async getConnection() {
            let local, releaseLock;
            return {
                async beginTransaction() {
                    const previous = store.tail;
                    store.tail = new Promise((resolve) => { releaseLock = resolve; });
                    await previous; local = structuredClone(store.state);
                },
                async commit() { if (local) store.state = local; local = null; releaseLock?.(); releaseLock = null; },
                async rollback() { local = null; releaseLock?.(); releaseLock = null; }, release() {},
                async execute(sql, params) {
                    store.calls.push(sql);
                    if (!local) throw new Error('Cancellation query outside transaction');
                    if (sql.includes('FROM orders') && sql.includes('FOR UPDATE')) {
                        if (!local.order || String(local.order.id) !== String(params[0]) || (sql.includes('user_id = ?') && String(local.order.user_id) !== String(params[1]))) return [[]];
                        return [[structuredClone(local.order)]];
                    }
                    if (sql.startsWith('SELECT id, amount FROM payments')) return [local.payments.filter((p) => p.status === 'paid')];
                    if (sql.startsWith('SELECT * FROM payments WHERE order_id = ?')) return [local.payments];
                    if (sql.startsWith('SELECT product_id')) return [local.items];
                    if (sql.startsWith('UPDATE products')) { local.stock += params[0]; local.writes++; return [{ affectedRows: 1 }]; }
                    if (sql.startsWith('UPDATE orders')) {
                        if (failUpdate) throw new Error('Simulated write failure');
                        local.writes++;
                        if (sql.includes("SET order_status = 'cancelled'")) Object.assign(local.order, { order_status: 'cancelled', cancel_request_status: 'accepted' });
                        else if (sql.includes("SET cancel_request_status = 'pending'")) Object.assign(local.order, { cancel_request_status: 'pending', cancel_request_reason: params[0] });
                        else if (sql.includes('SET cancel_request_status = ?')) { local.order.cancel_request_status = params[0]; if (params[0] === 'accepted') local.order.order_status = 'cancelled'; }
                        else if (sql.includes('SET order_status = ?')) local.order.order_status = params[0];
                        else throw new Error(`Unrecognized order update ${sql}`);
                        return [{ affectedRows: 1 }];
                    }
                    throw new Error(`Unhandled SQL ${sql}`);
                },
            };
        },
    };
    return { controller: loadCancellationController(db), db, store };
}

module.exports = { loadCancellationController, memoryHarness, defaultOrder, receipt, request, response };
