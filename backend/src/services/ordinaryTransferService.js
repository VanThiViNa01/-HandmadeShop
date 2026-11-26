// Single-payment compatibility for ordinary bank-transfer orders only. No connection on import.
const { cents, decimal } = require('./paymentService');
const { requireOrdinaryCheckoutSchema } = require('./ordinaryCheckoutService');
const error = (status, message) => Object.assign(new Error(message), { status });
const inconsistent = () => error(409, 'Khoản chuyển khoản cần đối soát; không ghi nhận thêm tiền.');
function transferState(order, payments) {
    if (!order || order.custom_request_id !== null || order.payment_method !== 'bank_transfer'
        || !['pending','confirmed','processing','ready','shipping','delivered','completed'].includes(order.order_status)
        || order.cancel_request_status === 'pending' || payments.length !== 1) throw inconsistent();
    const payment = payments[0];
    const total = cents(order.total_amount);
    const subtotal = cents(order.subtotal);
    const discount = order.discount_amount == null ? 0n : cents(order.discount_amount);
    const shippingDiscount = order.shipping_discount_amount == null ? 0n : cents(order.shipping_discount_amount);
    if (total <= 0n || discount < 0n || discount > subtotal
        || shippingDiscount < 0n || shippingDiscount > cents(order.shipping_fee)
        || total !== subtotal - discount + cents(order.shipping_fee) - shippingDiscount
        || String(payment.order_id) !== String(order.id) || payment.payment_method !== 'bank_transfer'
        || cents(payment.amount) !== total) throw inconsistent();
    if (payment.status === 'paid' && payment.paid_at && order.payment_status === 'paid') return { payment, total, paid: true };
    if (!['pending','unpaid'].includes(payment.status) || payment.paid_at || !['pending','unpaid'].includes(order.payment_status)) throw inconsistent();
    return { payment, total, paid: false };
}
function ordinaryTransferView(order, payments) {
    try {
        const state = transferState(order, payments);
        return { mode: 'legacy', payment_id: state.payment.id, amount: decimal(state.total),
            can_pay: !state.paid, can_confirm: !state.paid, paid: state.paid, blocked_reason: null };
    } catch (failure) {
        return { mode: 'legacy', can_pay: false, can_confirm: false, paid: false, blocked_reason: failure.message };
    }
}
async function confirmOrdinaryTransfer(db, { orderId, user, body }) {
    if (user?.role !== 'admin' || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0) throw error(403, 'Chỉ admin được xác nhận thực nhận tiền.');
    if (!Number.isSafeInteger(Number(body?.payment_id)) || Number(body.payment_id) <= 0) throw error(400, 'Cần đúng khoản thanh toán để xác nhận.');
    let expected;
    try { expected = cents(body?.expected_amount); } catch { throw error(400, 'Số tiền xác nhận không hợp lệ.'); }
    const connection = await db.getConnection();
    let committed = false;
    try {
        if (await requireOrdinaryCheckoutSchema(connection) !== 'legacy') throw error(503, 'API này chỉ dành cho chuyển khoản đơn thường trên cấu trúc một payment.');
        await connection.beginTransaction();
        // Same lock order as cancellation and the multi-payment service.
        const [orders] = await connection.execute('SELECT * FROM orders WHERE id = ? LIMIT 1 FOR UPDATE', [orderId]);
        if (!orders.length) throw error(404, 'Không tìm thấy đơn hàng.');
        const [payments] = await connection.execute('SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [orders[0].id]);
        const state = transferState(orders[0], payments);
        if (String(state.payment.id) !== String(body.payment_id) || state.total !== expected) throw inconsistent();
        if (state.paid) {
            await connection.commit(); committed = true;
            return { replayed: true, order_id: orders[0].id, payment_id: state.payment.id };
        }
        const [updated] = await connection.execute(`UPDATE payments SET status = 'paid', paid_at = NOW()
            WHERE id = ? AND order_id = ? AND status IN ('pending','unpaid') AND paid_at IS NULL`, [state.payment.id, orders[0].id]);
        if (updated.affectedRows !== 1) throw inconsistent();
        const [orderUpdated] = await connection.execute(`UPDATE orders SET payment_status = 'paid',
            order_status = CASE WHEN order_status = 'pending' THEN 'confirmed' ELSE order_status END
            WHERE id = ? AND payment_status IN ('pending','unpaid')`, [orders[0].id]);
        if (orderUpdated.affectedRows !== 1) throw inconsistent();
        await require('../services/ordinaryTransferReportService').markLatestReportConfirmed(connection,
            { orderId: orders[0].id, paymentId: state.payment.id, adminId: Number(user.id) });
        await connection.commit(); committed = true;
        return { replayed: false, order_id: orders[0].id, payment_id: state.payment.id };
    } catch (failure) {
        if (!committed) await connection.rollback();
        throw failure;
    } finally { connection.release(); }
}
module.exports = { transferState, ordinaryTransferView, confirmOrdinaryTransfer };
