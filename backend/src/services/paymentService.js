// No connection is opened by this module. Callers inject the transaction connection.
const paymentError = (status, message) => Object.assign(new Error(message), { status });
const conflict = () => paymentError(409, 'Dữ liệu thanh toán cần đối soát hoặc đã thay đổi. Vui lòng tải lại; không ghi nhận thêm tiền.');

function cents(value) {
    if (typeof value !== 'string' && typeof value !== 'number') throw conflict();
    const text = String(value);
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) throw conflict();
    const [whole, fraction = ''] = text.split('.');
    const result = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    if (result > 999999999999n) throw conflict();
    return result;
}
const decimal = (value) => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
const depositCents = (subtotal) => ((cents(subtotal) + 100n) / 200n) * 100n;

async function requirePaymentSchema(connection) {
    const [columns] = await connection.execute(`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('orders','payments')`);
    const get = (table, name) => columns.find((c) => c.TABLE_NAME === table && c.COLUMN_NAME === name);
    const [indexes] = await connection.execute(`SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX
        FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments'`);
    const unique = new Map();
    for (const index of indexes.filter((i) => Number(i.NON_UNIQUE) === 0)) {
        if (!unique.has(index.INDEX_NAME)) unique.set(index.INDEX_NAME, []);
        unique.get(index.INDEX_NAME).push(index);
    }
    const keys = [...unique.values()].map((rows) => rows.sort((a, b) => a.SEQ_IN_INDEX - b.SEQ_IN_INDEX).map((r) => r.COLUMN_NAME).join(','));
    const [tables] = await connection.execute(`SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('orders','payments')`);
    const stage = get('payments', 'payment_stage');
    const key = get('payments', 'confirmation_key');
    const compatible = stage?.COLUMN_TYPE === "enum('deposit','balance','full')" && stage.IS_NULLABLE === 'YES'
        && key?.COLUMN_TYPE === 'varchar(64)' && key.IS_NULLABLE === 'YES'
        && get('payments', 'confirmed_by')?.COLUMN_TYPE.startsWith('bigint')
        && get('payments', 'confirmation_paid_before')?.COLUMN_TYPE === 'decimal(12,2)'
        && get('payments', 'amount')?.COLUMN_TYPE === 'decimal(12,2)'
        && get('payments', 'paid_at') && get('orders', 'payment_status')?.COLUMN_TYPE.includes("'deposit_paid'")
        && keys.includes('order_id,payment_stage') && keys.includes('confirmation_key') && !keys.includes('order_id')
        && tables.length === 2 && tables.every((t) => t.ENGINE === 'InnoDB');
    // A case-sensitive key is necessary for exact replay matching.
    const [collations] = await connection.execute(`SELECT COLLATION_NAME FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND COLUMN_NAME = 'confirmation_key'`);
    if (!compatible || collations[0]?.COLLATION_NAME !== 'ascii_bin') {
        throw paymentError(503, 'Thanh toán đang tạm khóa: schema chưa tương thích. Cần migration đã được phê duyệt.');
    }
}

function paymentState(order, payments) {
    const total = cents(order.total_amount);
    const subtotal = cents(order.subtotal);
    const shipping = cents(order.shipping_fee);
    const handmade = Boolean(order.custom_request_id);
      // Legacy orders and handmade orders have no voucher discount; ordinary orders
      // may carry a server-calculated discount after the approved voucher migration.
      const discount = order.discount_amount == null ? 0n : cents(order.discount_amount);
    const shippingDiscount = order.shipping_discount_amount == null ? 0n : cents(order.shipping_discount_amount);
    const deposit = handmade ? depositCents(order.subtotal) : 0n;
      if (total <= 0n || discount < 0n || discount > subtotal || shippingDiscount < 0n || shippingDiscount > shipping
          || subtotal - discount + shipping - shippingDiscount !== total
          || (handmade && (discount !== 0n || shippingDiscount !== 0n || deposit <= 0n || deposit > total))) throw conflict();
    if (!['cod', 'bank_transfer'].includes(order.payment_method)) throw conflict();
    const legacy = payments.filter((p) => p.payment_stage == null);
    if (legacy.length > 1) throw conflict();
    const stages = new Set();
    let paid = 0n;
    for (const p of payments) {
        const amount = cents(p.amount);
        const allowedMethod = p.payment_method === order.payment_method
            || (handmade && order.payment_method === 'bank_transfer' && p.payment_stage === 'balance' && p.payment_method === 'cod');
        if (amount <= 0n || !['unpaid', 'pending', 'paid', 'failed'].includes(p.status) || !allowedMethod) throw conflict();
        // A failed attempt needs explicit reconciliation, never automatic reuse.
        if (p.status === 'failed' || (p.status === 'paid' && !p.paid_at) || (p.status !== 'paid' && p.paid_at)) throw conflict();
        if (p.payment_stage != null) {
            if (stages.has(p.payment_stage)) throw conflict();
            stages.add(p.payment_stage);
            const expected = p.payment_stage === 'deposit' && handmade ? deposit
                : p.payment_stage === 'balance' && handmade ? total - deposit
                    : p.payment_stage === 'full' && !handmade ? total : -1n;
            if (amount !== expected) throw conflict();
        }
        if (p.status === 'paid') paid += amount;
    }
    if (paid > total) throw conflict();
    if (legacy.some((p) => p.status === 'paid' && cents(p.amount) === deposit) && stages.has('deposit')) throw conflict();
    if (paid === total) {
        if (order.payment_status !== 'paid' || payments.some((p) => p.status !== 'paid')) throw conflict();
        return { paid, total, deposit, stage: null, amount: 0n, pending: null };
    }
    if (paid === 0n) {
        if (!['unpaid', 'pending'].includes(order.payment_status)) throw conflict();
    } else if (!handmade || paid !== deposit || order.payment_status !== 'deposit_paid') throw conflict();
    const stage = !handmade ? 'full' : paid === 0n ? 'deposit' : 'balance';
    const amount = stage === 'deposit' ? deposit : total - paid;
    // Legacy rows must agree with both stored order status and exact expected amounts.
    for (const p of legacy) {
        if (p.status === 'paid' && (!handmade || cents(p.amount) !== deposit || paid !== deposit)) throw conflict();
        if (p.status !== 'paid' && cents(p.amount) !== amount) throw conflict();
    }
    const unpaid = payments.filter((p) => p.status !== 'paid');
    if (unpaid.length > 1 || unpaid.some((p) => p.payment_stage != null && p.payment_stage !== stage)) throw conflict();
    if (stages.has('balance') && !payments.some((p) => p.status === 'paid' && (p.payment_stage === 'deposit' || p.payment_stage == null))) throw conflict();
    return { paid, total, deposit, stage, amount, pending: unpaid[0] || null, handmade };
}

function paymentView(order, payments, ready) {
    const base = { payment_schema_ready: ready, next_payment_stage: null, next_payment_amount: '0.00',
        next_payment_method: null, can_change_payment_method: false, payment_blocked_reason: null };
    if (!ready) return { ...base, payment_blocked_reason: 'Thanh toán đang tạm khóa để nâng cấp schema.' };
    try {
        const state = paymentState(order, payments);
        if (order.order_status === 'cancelled') return { ...base, payment_blocked_reason: 'Đơn hàng đã hủy.' };
        const canChangeHandmadeBalance = state.handmade && state.stage === 'balance'
            && order.cancel_request_status !== 'pending'
            && !['shipping', 'delivered', 'completed', 'cancelled', 'canceled'].includes(order.order_status);
        return { ...base, next_payment_stage: state.stage, next_payment_amount: decimal(state.amount),
            next_payment_method: state.pending?.payment_method || order.payment_method,
            can_change_payment_method: Boolean(canChangeHandmadeBalance) };
    } catch (error) { return { ...base, payment_blocked_reason: error.message }; }
}

function validateConfirmationBody(body) {
    if (!body || !['deposit', 'balance', 'full'].includes(body.payment_scope)
        || typeof body.confirmation_key !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(body.confirmation_key)) {
        throw paymentError(400, 'Cần đợt thanh toán cụ thể và mã xác nhận hợp lệ.');
    }
    let amount, expectedPaid;
    try { amount = cents(body.amount); expectedPaid = cents(body.expected_paid_amount); } catch { throw paymentError(400, 'Số tiền xác nhận không hợp lệ.'); }
    if (amount <= 0n) throw paymentError(400, 'Số tiền xác nhận phải lớn hơn 0.');
    return { amount, expectedPaid };
}

// Shared transaction core for Admin confirmation and the explicitly allowlisted demo flow.
// The caller owns begin/commit/rollback; this function never creates a second transaction.
async function confirmPaymentInTransaction(connection, { orderId, adminId, actorId = adminId, body,
    reportReviewNote = null, schemaReady = false, confirmationSource = 'manual' }) {
    const { amount, expectedPaid } = validateConfirmationBody(body);
    if (confirmationSource === 'sepay') {
        if (actorId != null) throw paymentError(400, 'Nguồn xác nhận SePay không hợp lệ.');
    } else if (!Number.isSafeInteger(Number(actorId)) || Number(actorId) <= 0) {
        throw paymentError(400, 'Tài khoản xác nhận không hợp lệ.');
    }
    if (!schemaReady) await requirePaymentSchema(connection);
    const confirmationKey = body.confirmation_key;
    const paymentScope = body.payment_scope;
    const [orders] = await connection.execute('SELECT * FROM orders WHERE id = ? LIMIT 1 FOR UPDATE', [orderId]);
    const order = orders[0];
    if (!order) throw paymentError(404, 'Không tìm thấy đơn hàng.');
    if (order.order_status === 'cancelled') throw paymentError(409, 'Không xác nhận thanh toán cho đơn đã hủy.');
    const [replays] = await connection.execute('SELECT * FROM payments WHERE confirmation_key = ?', [confirmationKey]);
    if (replays.length) {
        const p = replays[0];
        if (String(p.order_id) !== String(order.id) || p.status !== 'paid' || p.payment_stage !== paymentScope
            || cents(p.amount) !== amount || cents(p.confirmation_paid_before) !== expectedPaid) throw conflict();
        if (order.custom_request_id == null && order.payment_method === 'bank_transfer') {
            await require('./ordinaryTransferReportService').markLatestReportConfirmed(connection,
                { orderId: order.id, paymentId: p.id, actorId, reviewNote: reportReviewNote });
        }
        return { replayed: true };
    }
    if (order.custom_request_id == null && order.payment_method === 'cod'
        && (order.order_status !== 'shipping' || paymentScope !== 'full')) {
        throw paymentError(409, 'Chỉ xác nhận đã thu đủ tiền COD khi đơn đang ở trạng thái đang giao. Đơn đã giao cần được đối soát riêng.');
    }
    const [payments] = await connection.execute('SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [order.id]);
    const state = paymentState(order, payments);
    // Never reinterpret a repeated deposit as a balance confirmation.
    if (state.stage !== paymentScope || state.amount !== amount || state.paid !== expectedPaid || state.paid + amount > state.total) throw conflict();
    if (state.handmade && paymentScope === 'balance' && state.pending?.payment_method === 'cod'
        && order.order_status !== 'shipping') {
        throw paymentError(409, 'Chỉ xác nhận đã thu COD phần còn lại khi đơn đang giao và cửa hàng đã thực nhận tiền.');
    }
    let confirmedPaymentId = state.pending?.id || null;
    if (state.pending) {
        const [updated] = await connection.execute(`UPDATE payments SET payment_stage = ?, status = 'paid', paid_at = NOW(),
            confirmed_by = ?, confirmation_key = ?, confirmation_paid_before = ?
            WHERE id = ? AND status IN ('unpaid','pending')`,
        [state.stage, actorId, confirmationKey, decimal(state.paid), state.pending.id]);
        if (updated.affectedRows !== 1) throw conflict();
    } else {
        const [inserted] = await connection.execute(`INSERT INTO payments
            (order_id, payment_method, amount, status, payment_stage, paid_at, confirmed_by, confirmation_key, confirmation_paid_before)
            VALUES (?, ?, ?, 'paid', ?, NOW(), ?, ?, ?)`,
        [order.id, order.payment_method, decimal(amount), state.stage, actorId, confirmationKey, decimal(state.paid)]);
        confirmedPaymentId = inserted.insertId;
    }
    const nextPaymentStatus = state.paid + amount === state.total ? 'paid' : 'deposit_paid';
    await connection.execute('UPDATE orders SET payment_status = ? WHERE id = ?', [nextPaymentStatus, order.id]);
    // Ordinary transfers become ready for fulfillment only after receipt confirmation.
    if (order.custom_request_id == null && order.payment_method === 'bank_transfer'
        && order.order_status === 'pending' && nextPaymentStatus === 'paid') {
        await connection.execute("UPDATE orders SET order_status = 'confirmed' WHERE id = ? AND order_status = 'pending'", [order.id]);
    }
    if (order.custom_request_id == null && order.payment_method === 'bank_transfer'
        && nextPaymentStatus === 'paid' && confirmedPaymentId != null) {
        await require('./ordinaryTransferReportService').markLatestReportConfirmed(connection,
            { orderId: order.id, paymentId: confirmedPaymentId, actorId, reviewNote: reportReviewNote });
    }
    return { replayed: false, paymentId: confirmedPaymentId, paymentStage: paymentScope };
}

async function confirmPayment(db, { orderId, adminId, body }) {
    validateConfirmationBody(body);
    const connection = await db.getConnection();
    let committed = false;
    try {
        await requirePaymentSchema(connection);
        await connection.beginTransaction();
        const result = await confirmPaymentInTransaction(connection, { orderId, actorId: adminId, body, schemaReady: true });
        await connection.commit(); committed = true;
        return result;
    } catch (error) {
        if (!committed) await connection.rollback();
        if (error.code === 'ER_DUP_ENTRY') throw conflict();
        throw error;
    } finally { connection.release(); }
}

module.exports = { cents, decimal, depositCents, requirePaymentSchema, paymentState, paymentView,
    validateConfirmationBody, confirmPaymentInTransaction, confirmPayment };
