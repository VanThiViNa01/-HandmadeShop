const db = require('../config/database');
const { cents, requirePaymentSchema, paymentState, decimal, confirmPaymentInTransaction } = require('./paymentService');
const { createForUser, createForUserInTransaction, notifyAdmins, notifyAdminsInTransaction } = require('./notificationService');
const { randomUUID } = require('node:crypto');

const reportError = (status, message) => Object.assign(new Error(message), { status });
const missingTable = error => error?.code === 'ER_NO_SUCH_TABLE' || Number(error?.errno) === 1146;
const SIMULATION_REVIEW_NOTE = 'MANUAL_TRANSFER_SIMULATION: Thanh toán mô phỏng, không phải giao dịch ngân hàng đã đối soát.';

function parsePositiveId(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const text = String(value).trim();
    if (!/^\d{1,15}$/.test(text)) return null;
    const id = Number(text);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function resolveManualTransferSimulation(env) {
    if (env?.MANUAL_TRANSFER_SIMULATION !== '1') return { selected: false };
    // Simulation is available only in an explicitly marked development demo.
    // Production (or an unset NODE_ENV) always keeps the manual review flow.
    if (env.NODE_ENV !== 'development' || env.MANUAL_TRANSFER_SIMULATION_ENV !== 'demo') return { selected: false };
    const systemUserId = parsePositiveId(env.MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID);
    const databaseName = String(env.MANUAL_TRANSFER_SIMULATION_DATABASE_NAME || '').trim();
    if (!systemUserId || !/^[A-Za-z0-9_]+$/.test(databaseName)) {
        throw reportError(503, 'Mô phỏng chuyển khoản chưa được cấu hình đầy đủ ở máy chủ.');
    }
    const databaseHost = String(env.DB_HOST || 'localhost').trim().toLowerCase();
    if (!['localhost', '127.0.0.1', '::1'].includes(databaseHost)) {
        throw reportError(503, 'Mô phỏng chuyển khoản chỉ được phép khi database ở máy cục bộ.');
    }
    return { selected: true, systemUserId, databaseName };
}

async function requireSimulationDatabase(connection, expectedDatabaseName) {
    const [rows] = await connection.execute('SELECT DATABASE() AS database_name');
    const actualDatabaseName = String(rows[0]?.database_name || '');
    if (!actualDatabaseName || actualDatabaseName.toLowerCase() !== expectedDatabaseName.toLowerCase()) {
        throw reportError(503, 'Mô phỏng chuyển khoản chỉ được phép trên database demo đã cấu hình.');
    }
}

async function requireSimulationSystemUser(connection, systemUserId) {
    const [rows] = await connection.execute('SELECT id, role, status FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [systemUserId]);
    if (!rows.length || rows[0].role !== 'customer' || rows[0].status !== 'blocked') {
        throw reportError(503, 'Tài khoản hệ thống mô phỏng chưa được tạo hoặc chưa ở trạng thái khóa an toàn.');
    }
    return rows[0];
}

async function requireReportTable(connection) {
    const [rows] = await connection.execute(`SELECT TABLE_NAME FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ordinary_transfer_reports' LIMIT 1`);
    if (!rows.length) throw reportError(503, 'Tính năng báo chuyển khoản chưa được kích hoạt. Vui lòng liên hệ cửa hàng.');
}

function isEligibleOrder(order) {
    return Boolean(order && order.custom_request_id == null && order.payment_method === 'bank_transfer'
        && order.cancel_request_status !== 'pending'
        && !['cancelled', 'canceled', 'completed'].includes(order.order_status));
}

async function readLatestReport(executor, { orderId, paymentId }) {
    try {
        await requireReportTable(executor);
        const [rows] = await executor.execute(`SELECT id, order_id, payment_id, order_code_snapshot,
            amount_snapshot, status, reported_at, reviewed_at, review_note
            FROM ordinary_transfer_reports WHERE order_id = ? AND payment_id = ?
            ORDER BY id DESC LIMIT 1`, [orderId, paymentId]);
        return { available: true, report: rows[0] || null };
    } catch (error) {
        if (missingTable(error) || error.status === 503) return { available: false, report: null };
        throw error;
    }
}

async function submitTransferReport(pool = db, { orderId, userId }, {
    notifyAdmin = notifyAdmins, notifySimulation = notifyAdminsInTransaction, env = process.env
} = {}) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw reportError(401, 'Vui lòng đăng nhập để báo chuyển khoản.');
    const connection = await pool.getConnection();
    let committed = false;
    let transactionStarted = false;
    let result;
    let simulationNotification = null;
    try {
        await requireReportTable(connection);
        await connection.beginTransaction();
        transactionStarted = true;
        const [orders] = await connection.execute(`SELECT * FROM orders WHERE id = ? AND user_id = ?
            LIMIT 1 FOR UPDATE`, [orderId, userId]);
        const order = orders[0];
        if (!order) throw reportError(404, 'Không tìm thấy đơn hàng.');
        if (!isEligibleOrder(order)) throw reportError(409, 'Chỉ có thể báo chuyển khoản cho đơn bán sẵn đang chờ thanh toán.');
        const simulation = resolveManualTransferSimulation(env);
        if (simulation.selected) await requireSimulationDatabase(connection, simulation.databaseName);

        const [payments] = await connection.execute('SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [order.id]);
        let state;
        try { state = paymentState(order, payments); }
        catch { throw reportError(409, 'Thông tin khoản thanh toán không hợp lệ hoặc cần cửa hàng đối soát.'); }
        const reportPayment = state.pending || payments[0];
        const [priorRows] = await connection.execute(`SELECT id, status, reported_at, review_note FROM ordinary_transfer_reports
            WHERE order_id = ? AND payment_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE`, [order.id, reportPayment.id]);
        const prior = priorRows[0];

        if (state.paid === state.total && prior?.status === 'confirmed') {
            await connection.commit(); committed = true;
            result = { replayed: true, simulated: prior.review_note === SIMULATION_REVIEW_NOTE,
                report_id: prior.id, reported_at: prior.reported_at, order_id: order.id,
                order_code: order.order_code, amount: decimal(state.total) };
        } else if (state.paid >= state.total || !state.pending || state.stage !== 'full' || state.amount !== state.total) {
            throw reportError(409, 'Đơn hàng không còn khoản chuyển khoản toàn bộ cần thanh toán.');
        } else {
            const payment = state.pending;
            if (prior?.status === 'confirmed') throw reportError(409, 'Trạng thái report và payment không đồng nhất; cần cửa hàng đối soát.');
            if (prior?.status === 'reported' && !simulation.selected) {
                await connection.commit(); committed = true;
                result = { replayed: true, simulated: false, report_id: prior.id, reported_at: prior.reported_at,
                    order_id: order.id, order_code: order.order_code, amount: decimal(state.amount) };
            } else {
                let reportId = prior?.status === 'reported' ? prior.id : null;
                let reportedAt = prior?.status === 'reported' ? prior.reported_at : null;
                if (reportId == null) {
                    const [inserted] = await connection.execute(`INSERT INTO ordinary_transfer_reports
                        (order_id, payment_id, customer_user_id, order_code_snapshot, amount_snapshot, status, reported_at)
                        VALUES (?, ?, ?, ?, ?, 'reported', NOW(3))`, [order.id, payment.id, order.user_id, order.order_code, decimal(state.amount)]);
                    reportId = inserted.insertId;
                    const [reports] = await connection.execute(`SELECT id, reported_at FROM ordinary_transfer_reports WHERE id = ?`, [reportId]);
                    reportedAt = reports[0]?.reported_at || new Date();
                }

                if (simulation.selected) {
                    await requireSimulationSystemUser(connection, simulation.systemUserId);
                    const simulatedConfirmationKey = `sim_${randomUUID()}`;
                    await confirmPaymentInTransaction(connection, {
                        orderId: order.id,
                        actorId: simulation.systemUserId,
                        body: { payment_scope: state.stage, amount: decimal(state.amount),
                            expected_paid_amount: decimal(state.paid), confirmation_key: simulatedConfirmationKey },
                        reportReviewNote: SIMULATION_REVIEW_NOTE
                    });
                    simulationNotification = {
                        type: 'ordinary_transfer_simulated_payment',
                        title: 'Đã xác nhận thanh toán mô phỏng',
                        message: `Đơn ${order.order_code} · ${Number(decimal(state.amount)).toLocaleString('vi-VN')}đ · MÔ PHỎNG, không phải giao dịch ngân hàng đã đối soát.`,
                        targetUrl: `/admin/orders/${order.id}`,
                        dedupeKey: `ordinary-transfer-simulation:${reportId}`
                    };
                    await notifySimulation(connection, simulationNotification);
                }
                await connection.commit(); committed = true;
                result = { replayed: false, simulated: simulation.selected, report_id: reportId, reported_at: reportedAt,
                    order_id: order.id, order_code: order.order_code, amount: decimal(state.amount) };
            }
        }
    } catch (error) {
        if (transactionStarted && !committed) await connection.rollback();
        if (missingTable(error)) throw reportError(503, 'Tính năng báo chuyển khoản chưa được kích hoạt. Vui lòng liên hệ cửa hàng.');
        throw error;
    } finally { connection.release(); }

    if (!result.simulated && !result.replayed) {
        const time = new Date(result.reported_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
        void notifyAdmin({ type: 'ordinary_transfer_reported', title: 'Khách báo đã chuyển khoản',
            message: `Đơn ${result.order_code} · ${Number(result.amount).toLocaleString('vi-VN')}đ · ${time}`,
            targetUrl: `/admin/orders/${result.order_id}`, dedupeKey: `ordinary-transfer-report:${result.report_id}` });
    }
    return { replayed: result.replayed, simulated: Boolean(result.simulated), report_id: result.report_id,
        reported_at: result.reported_at };
}

async function submitHandmadeBalanceTransfer(pool = db, { orderId, userId }, {
    env = process.env, notifyAdmin = notifyAdmins,
    notifySimulation = notifyAdminsInTransaction,
    notifyCustomer = createForUserInTransaction,
} = {}) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw reportError(401, 'Vui lòng đăng nhập để báo chuyển khoản.');
    const simulation = resolveManualTransferSimulation(env);
    const connection = await pool.getConnection();
    let transactionStarted = false;
    let committed = false;
    let result;
    try {
        await requirePaymentSchema(connection);
        await connection.beginTransaction();
        transactionStarted = true;
        const [orders] = await connection.execute('SELECT * FROM orders WHERE id = ? AND user_id = ? LIMIT 1 FOR UPDATE', [orderId, userId]);
        const order = orders[0];
        if (!order) throw reportError(404, 'Không tìm thấy đơn hàng.');
        if (order.custom_request_id == null || order.payment_method !== 'bank_transfer'
            || order.cancel_request_status === 'pending' || ['cancelled', 'canceled'].includes(order.order_status)) {
            throw reportError(409, 'Chỉ có thể báo chuyển khoản cho đơn Handmade hợp lệ.');
        }

        let systemUser = null;
        if (simulation.selected) {
            await requireSimulationDatabase(connection, simulation.databaseName);
            systemUser = await requireSimulationSystemUser(connection, simulation.systemUserId);
        }
        const [payments] = await connection.execute('SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [order.id]);
        let state;
        try { state = paymentState(order, payments); }
        catch { throw reportError(409, 'Thông tin thanh toán cần được cửa hàng đối soát.'); }

        if (simulation.selected && state.paid === state.total && state.stage == null) {
            const simulatedBalance = payments.find(payment => payment.payment_stage === 'balance' && payment.status === 'paid'
                && String(payment.confirmed_by) === String(systemUser.id) && String(payment.confirmation_key || '').startsWith('sim_')
                && cents(payment.amount) === state.total - state.deposit);
            if (!simulatedBalance || order.payment_status !== 'paid') throw reportError(409, 'Đơn hàng đã thanh toán đủ.');
            await connection.commit(); committed = true;
            result = { simulated: true, replayed: true, order_id: order.id, amount: decimal(cents(simulatedBalance.amount)),
                deposit_amount: decimal(state.deposit), paid_amount: decimal(state.total), remaining_amount: '0.00', paid_at: simulatedBalance.paid_at };
        } else {
            if (state.stage !== 'balance' || state.amount <= 0n || state.paid !== state.deposit) {
                throw reportError(409, 'Đơn hàng không còn khoản thanh toán Handmade cần xử lý.');
            }
            if ((state.pending?.payment_method || order.payment_method) !== 'bank_transfer') {
                throw reportError(409, 'Phần còn lại đang chọn COD; không thể gửi báo chuyển khoản.');
            }
            if (simulation.selected) {
                const confirmationKey = `sim_${randomUUID()}`;
                await confirmPaymentInTransaction(connection, { orderId: order.id, actorId: systemUser.id,
                    body: { payment_scope: 'balance', amount: decimal(state.amount), expected_paid_amount: decimal(state.paid), confirmation_key: confirmationKey } });
                const [confirmedPayments] = await connection.execute('SELECT id, amount, paid_at FROM payments WHERE confirmation_key = ? AND order_id = ? LIMIT 1', [confirmationKey, order.id]);
                if (!confirmedPayments[0]) throw reportError(409, 'Không đọc lại được khoản thanh toán vừa xác nhận.');
                const balance = decimal(state.total - state.paid - state.amount);
                const adminEvent = { type: 'handmade_balance_payment_simulated', title: 'Đã xác nhận phần thanh toán còn lại (Demo)',
                    message: `Đơn ${order.order_code} · ${Number(decimal(state.amount)).toLocaleString('vi-VN')}đ · mô phỏng thanh toán Handmade.`,
                    targetUrl: `/admin/orders/${order.id}`, dedupeKey: `handmade-balance-payment:${order.id}:simulation` };
                await notifySimulation(connection, adminEvent);
                await notifyCustomer(connection, { userId: order.user_id, type: 'handmade_balance_payment_simulated',
                    title: 'Thanh toán thành công', message: `Đã ghi nhận ${Number(decimal(state.amount)).toLocaleString('vi-VN')}đ cho phần còn lại của đơn ${order.order_code}.`,
                    targetUrl: `/orders/${order.id}`, dedupeKey: `handmade-balance-payment:${order.id}:simulation:customer` });
                await connection.commit(); committed = true;
                result = { simulated: true, replayed: false, order_id: order.id, amount: decimal(state.amount),
                    deposit_amount: decimal(state.deposit), paid_amount: decimal(state.paid + state.amount), remaining_amount: balance,
                    paid_at: confirmedPayments[0].paid_at };
            } else {
                await connection.commit(); committed = true;
                result = { simulated: false, replayed: false, order_id: order.id, amount: decimal(state.amount),
                    deposit_amount: decimal(state.deposit), paid_amount: decimal(state.paid), remaining_amount: decimal(state.total - state.paid) };
            }
        }
    } catch (error) {
        if (transactionStarted && !committed) await connection.rollback();
        throw error;
    } finally { connection.release(); }

    if (!result.simulated && !result.replayed) {
        const notified = await notifyAdmin({ type: 'handmade_balance_transfer_reported', title: 'Khách báo đã chuyển khoản phần còn lại',
            message: `Đơn ${orderId} · ${Number(result.amount).toLocaleString('vi-VN')}đ. Cần kiểm tra giao dịch trước khi xác nhận.`,
            targetUrl: `/admin/orders/${orderId}`, dedupeKey: `handmade-balance-transfer:${orderId}:reported` });
        if (!notified) throw reportError(503, 'Chưa gửi được thông báo cho cửa hàng. Vui lòng thử lại.');
    }
    return result;
}

async function listPendingTransferReports(pool = db, { limit = 100 } = {}) {
    try {
        await requireReportTable(pool);
        const [rows] = await pool.execute(`SELECT r.id, r.order_id, r.payment_id, r.customer_user_id,
            r.order_code_snapshot AS order_code, r.amount_snapshot AS amount, r.status, r.reported_at,
            u.full_name AS customer_name
            FROM ordinary_transfer_reports r
            LEFT JOIN users u ON u.id = r.customer_user_id
            WHERE r.status = 'reported' AND r.order_id IS NOT NULL AND r.payment_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = r.payment_id AND p.status = 'paid')
            ORDER BY r.reported_at ASC, r.id ASC LIMIT ?`, [Math.min(Math.max(Number(limit) || 100, 1), 200)]);
        return rows;
    } catch (error) {
        if (missingTable(error)) throw reportError(503, 'Bảng theo dõi báo chuyển khoản chưa được tạo.');
        throw error;
    }
}

async function markLatestReportConfirmed(connection, { orderId, paymentId, adminId, actorId = adminId, reviewNote = null }) {
    try {
        const [rows] = await connection.execute(`SELECT id FROM ordinary_transfer_reports
            WHERE order_id = ? AND payment_id = ? AND status = 'reported'
            ORDER BY id DESC LIMIT 1 FOR UPDATE`, [orderId, paymentId]);
        if (!rows.length) return false;
        const [updated] = await connection.execute(`UPDATE ordinary_transfer_reports
            SET status = 'confirmed', reviewed_by = ?, reviewed_at = NOW(3), review_note = ?
            WHERE id = ? AND status = 'reported'`, [actorId, reviewNote, rows[0].id]);
        return updated.affectedRows === 1;
    } catch (error) {
        // Existing manual confirmation must keep working before the prepared migration is applied.
        if (missingTable(error)) return false;
        throw error;
    }
}

async function markReportNotReceived(pool = db, { reportId, adminId }, { notifyCustomer = createForUser } = {}) {
    if (!Number.isSafeInteger(Number(adminId)) || Number(adminId) <= 0) throw reportError(403, 'Chỉ admin được xử lý báo chuyển khoản.');
    const connection = await pool.getConnection();
    let committed = false;
    let transactionStarted = false;
    let customerUserId = null;
    let orderId = null;
    try {
        await requireReportTable(connection);
        const [refs] = await connection.execute('SELECT order_id FROM ordinary_transfer_reports WHERE id = ? LIMIT 1', [reportId]);
        if (!refs.length || refs[0].order_id == null) throw reportError(404, 'Không tìm thấy báo chuyển khoản còn liên kết đơn hàng.');
        orderId = refs[0].order_id;
        await connection.beginTransaction();
        transactionStarted = true;
        const [orders] = await connection.execute('SELECT id, payment_method, custom_request_id, payment_status, order_status FROM orders WHERE id = ? LIMIT 1 FOR UPDATE', [orderId]);
        if (!orders.length || orders[0].custom_request_id != null || orders[0].payment_method !== 'bank_transfer') {
            throw reportError(409, 'Báo cáo không còn thuộc đơn bán sẵn chuyển khoản hợp lệ.');
        }
        const [payments] = await connection.execute('SELECT id, status, paid_at FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [orderId]);
        if (orders[0].payment_status === 'paid' || payments.some(payment => payment.status === 'paid' || payment.paid_at)) {
            throw reportError(409, 'Khoản thanh toán đã được ghi nhận; không thể đánh dấu chưa nhận tiền.');
        }
        const [reports] = await connection.execute(`SELECT id, payment_id, customer_user_id, status FROM ordinary_transfer_reports
            WHERE id = ? AND order_id = ? LIMIT 1 FOR UPDATE`, [reportId, orderId]);
        const report = reports[0];
        if (!report) throw reportError(404, 'Không tìm thấy báo chuyển khoản.');
        if (report.status !== 'reported') throw reportError(409, 'Báo chuyển khoản này đã được xử lý.');
        if (!payments.some(payment => String(payment.id) === String(report.payment_id))) {
            throw reportError(409, 'Khoản thanh toán không còn tồn tại; cần đối soát thủ công.');
        }
        const [updated] = await connection.execute(`UPDATE ordinary_transfer_reports
            SET status = 'not_received', reviewed_by = ?, reviewed_at = NOW(3), review_note = 'Admin chưa xác nhận đã nhận tiền'
            WHERE id = ? AND status = 'reported'`, [adminId, reportId]);
        if (updated.affectedRows !== 1) throw reportError(409, 'Báo chuyển khoản vừa được xử lý.');
        customerUserId = report.customer_user_id;
        await connection.commit(); committed = true;
    } catch (error) {
        if (transactionStarted && !committed) await connection.rollback();
        if (missingTable(error)) throw reportError(503, 'Bảng theo dõi báo chuyển khoản chưa được tạo.');
        throw error;
    } finally { connection.release(); }
    if (customerUserId != null) void notifyCustomer({ userId: customerUserId, type: 'ordinary_transfer_not_received',
        title: 'Shop chưa xác nhận nhận được tiền', message: 'Đơn vẫn chưa thanh toán. Bạn có thể kiểm tra lại thông tin và báo chuyển khoản lần nữa.',
        targetUrl: `/orders/${orderId}`, dedupeKey: `ordinary-transfer-report:${reportId}:not-received` });
    return { order_id: orderId };
}

module.exports = { isEligibleOrder, readLatestReport, submitTransferReport, listPendingTransferReports,
    markLatestReportConfirmed, markReportNotReceived, requireReportTable, resolveManualTransferSimulation,
    requireSimulationDatabase, requireSimulationSystemUser, submitHandmadeBalanceTransfer, SIMULATION_REVIEW_NOTE };
