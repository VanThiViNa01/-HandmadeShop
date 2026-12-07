const db = require("../config/database");
const { requirePaymentSchema, paymentView, paymentState, confirmPayment, depositCents, decimal, cents } = require('../services/paymentService');
const { calculateHandmadeOrderMoney } = require('../utils/handmadeOrderMoney');
const { getPublicBankTransferQrConfig } = require('../services/bankTransferQrConfig');

const { requireOrdinaryCheckoutSchema, requireBuyNowCheckoutSchema } = require('../services/ordinaryCheckoutService');
const { createForUser, notifyAdmins } = require('../services/notificationService');
const { coordinateColumnsState, coordinateRequestPresent, deliveryCoordinateCapability, readCoordinatePair } = require('../utils/deliveryCoordinates');
const { lockVoucherForOrder, voucherOrderColumnsState, voucherFeatureState } = require('../services/voucherService');
const { listSePayEventsForOrder } = require('../services/sepayProviderEventService');
const { readLatestReport, submitTransferReport, submitHandmadeBalanceTransfer, listPendingTransferReports, markReportNotReceived } = require('../services/ordinaryTransferReportService');
const { createLoyaltyService, calculateEarnedPoints } = require('../services/loyaltyService');
const loyaltyService = createLoyaltyService();

const SHIPPING_FEE = 30000;

const statusLabels = {
    pending: "Chờ xác nhận",
    confirmed: "Chờ lấy hàng",
    processing: "Đang chuẩn bị",
    ready: "Sẵn sàng giao hàng",
    shipping: "Đang giao hàng",
    delivered: "Đã giao hàng",
    completed: "Hoàn thành",
    cancelled: "Đã hủy"
};

const handmadeStatusLabels = {
    pending: 'Chờ xác nhận đơn',
    confirmed: 'Chờ thực hiện',
    processing: 'Đang làm sản phẩm handmade',
    ready: 'Sản phẩm đã hoàn thiện',
    shipping: 'Đang giao hàng',
    delivered: 'Đã giao hàng',
    completed: 'Hoàn thành đơn hàng',
    cancelled: 'Đã hủy'
};

const getOrderStatusLabel = (order) => order.custom_request_id
    ? handmadeStatusLabels[order.order_status] || statusLabels[order.order_status] || order.order_status
    : order.order_status === 'pending' && order.payment_method === 'bank_transfer'
        && ['pending', 'unpaid'].includes(order.payment_status)
        ? 'Chờ thanh toán'
        : statusLabels[order.order_status] || order.order_status;

const getOrderPaymentStatusLabel = (order, paymentStatus = order.payment_status) =>
    !order.custom_request_id && order.order_status === 'pending' && order.payment_method === 'bank_transfer'
        && ['pending', 'unpaid'].includes(order.payment_status) && ['pending', 'unpaid'].includes(paymentStatus)
        ? 'Chờ thanh toán'
        : paymentStatusLabels[paymentStatus] || paymentStatus;

const handmadeStatusTransitions = {
    pending: 'confirmed',
    confirmed: 'processing',
    processing: 'ready',
    ready: 'shipping',
    shipping: 'delivered',
    delivered: 'completed'
};

const ordinaryStatusTransitions = {
    pending: 'confirmed',
    confirmed: 'shipping',
    processing: 'ready',
    ready: 'shipping',
    shipping: 'delivered',
    delivered: 'completed'
};

const allowedOrderStatuses = Object.keys(statusLabels);

const paymentMethodLabels = {
    cod: "Thanh toán khi nhận hàng",
    bank_transfer: "Chuyển khoản ngân hàng"
};

const paymentStatusLabels = {
    unpaid: "Chưa thanh toán",
    pending: "Chờ xác nhận thanh toán",
    deposit_paid: "Đã thanh toán cọc",
    paid: "Đã thanh toán",
    failed: "Thanh toán thất bại"
};

const cancelRequestStatusLabels = {
    none: "Chưa có yêu cầu hủy",
    pending: "Chờ admin xử lý",
    accepted: "Đã chấp nhận hủy",
    rejected: "Đã từ chối hủy"
};

const getInitialPaymentStatus = (paymentMethod) => {
    return paymentMethod === "bank_transfer" ? "pending" : "unpaid";
};

const getCustomOrderDepositAmount = (subtotal) => decimal(depositCents(subtotal));

const buyNowMarker = (key) => `[[LNBN1:${key}]]`;
const noteLength = (value) => ({ characters: Array.from(value).length, bytes: Buffer.byteLength(value, 'utf8') });
const stripBuyNowMarker = (note) => {
    if (typeof note !== 'string') return note;
    const cleaned = note.replace(/(?:\r?\n)?\[\[LNBN1:[A-Za-z0-9_-]{20,80}\]\]$/, '').trimEnd();
    return cleaned || null;
};
const noteWithBuyNowMarker = (note, key) => `${note ? `${note}\n` : ''}${buyNowMarker(key)}`;

const formatOrderCode = (id) => {
    return `DH${String(id).padStart(6, "0")}`;
};

const findUnresolvedHandmadeBalanceEvent = async (connection, order) => {
    const [events] = await connection.execute(
        `SELECT id FROM payment_provider_events
         WHERE provider = 'sepay' AND transfer_type = 'in'
           AND (order_id_snapshot = ? OR order_code_snapshot = ? OR payment_code = ?)
           AND (processing_status = 'received' OR (processing_status = 'needs_review' AND review_status = 'open'))
         ORDER BY received_at ASC, id ASC LIMIT 1`,
        [order.id, order.order_code, order.order_code]
    );
    return events[0] || null;
};

const validateCheckoutPayload = ({ receiver_name, receiver_phone, shipping_address, payment_method }) => {
    if (!receiver_name || !receiver_name.trim()) return "Vui lòng nhập họ tên người nhận";
    if (!receiver_phone || !receiver_phone.trim()) return "Vui lòng nhập số điện thoại người nhận";
    if (!shipping_address || !shipping_address.trim()) return "Vui lòng nhập địa chỉ giao hàng";
    if (!["cod", "bank_transfer"].includes(payment_method)) return "Phương thức thanh toán không hợp lệ";
    return null;
};

const getOrderDetailById = async (orderId, userId = null) => {
    const params = [orderId];
    let ownerCondition = "";

    if (userId) {
        ownerCondition = "AND o.user_id = ?";
        params.push(userId);
    }

    let coordinateState = { available: false };
    try { coordinateState = await coordinateColumnsState(db, 'orders'); } catch { /* Keep legacy order details readable if optional coordinate metadata is unavailable. */ }
    const coordinateSelect = coordinateState.available
        ? ', o.shipping_latitude, o.shipping_longitude'
        : ', NULL AS shipping_latitude, NULL AS shipping_longitude';
    const voucherState = await voucherOrderColumnsState(db);
    const voucherFeatures = voucherState ? await voucherFeatureState(db) : { shipping_discount: false };
    const voucherSelect = voucherState
        ? `, o.voucher_id, o.voucher_code, o.discount_amount${voucherFeatures.shipping_discount ? ', o.shipping_discount_amount' : ', 0.00 AS shipping_discount_amount'}`
        : ', NULL AS voucher_id, NULL AS voucher_code, 0.00 AS discount_amount, 0.00 AS shipping_discount_amount';
    const [orders] = await db.execute(
        `SELECT
            o.id, o.user_id, o.custom_request_id, o.order_code, o.receiver_name, o.receiver_phone,
            o.shipping_address, o.subtotal, o.shipping_fee, o.total_amount${coordinateSelect}${voucherSelect},
            o.payment_method, o.payment_status, o.order_status, o.note,
            o.cancel_request_status, o.cancel_request_reason, o.cancel_requested_at,
            o.cancel_request_decision_note, o.cancel_request_decided_at, o.cancel_request_decided_by,
            o.created_at, o.updated_at,
            u.full_name AS customer_name,
            u.email AS customer_email,
            cr.request_code AS custom_request_code,
            cr.title AS custom_request_title
         FROM orders o
         JOIN users u ON u.id = o.user_id
         LEFT JOIN custom_requests cr ON cr.id = o.custom_request_id
         WHERE o.id = ? ${ownerCondition}
         LIMIT 1`,
        params
    );

    if (orders.length === 0) {
        return null;
    }

    const [items] = await db.execute(
        `SELECT
            oi.id, oi.product_id, oi.product_name, oi.price, oi.quantity,
            oi.subtotal, pi.image_url,
            r.id AS review_id,
            r.rating AS review_rating,
            r.comment AS review_comment,
            r.created_at AS review_created_at
         FROM order_items oi
         LEFT JOIN product_images pi
            ON pi.product_id = oi.product_id
            AND pi.is_primary = TRUE
         LEFT JOIN reviews r
            ON r.order_id = oi.order_id
            AND r.product_id = oi.product_id
            AND r.user_id = ?
         WHERE oi.order_id = ?
         ORDER BY oi.id ASC`,
        [orders[0].user_id, orderId]
    );

    let paymentSchemaReady = true;
    try { await requirePaymentSchema(db); } catch (error) {
        if (error.status !== 503) throw error;
        paymentSchemaReady = false;
    }
    const paymentMetadata = paymentSchemaReady ? ', payment_stage, confirmed_by' : '';
    const simulationSystemUserId = String(process.env.MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID || '');
    const confirmationKeySelect = paymentSchemaReady ? ', confirmation_key' : '';
    const [payments] = await db.execute(
        `SELECT id, order_id, payment_method, amount, status, paid_at, transaction_code, created_at, updated_at${paymentMetadata}${confirmationKeySelect}
         FROM payments
         WHERE order_id = ?
         ORDER BY id DESC`,
        [orderId]
    );

    let ordinaryTransfer = null;
    if (!paymentSchemaReady && orders[0].custom_request_id === null && orders[0].payment_method === 'bank_transfer') {
        try {
            if (await requireOrdinaryCheckoutSchema(db) === 'legacy') {
                ordinaryTransfer = require('../services/ordinaryTransferService').ordinaryTransferView(orders[0], payments);
            }
        } catch (error) { if (error.status !== 503) throw error; }
    }
    const isCustomOrder = Boolean(orders[0].custom_request_id);
    const depositAmount = isCustomOrder ? getCustomOrderDepositAmount(orders[0].subtotal) : 0;
    const paidCents = payments.filter((payment) => payment.status === 'paid')
        .reduce((sum, payment) => sum + cents(payment.amount), 0n);
    const totalCents = cents(orders[0].total_amount);
    const paidAmount = decimal(paidCents);
    const orderPaymentView = paymentView(orders[0], payments, paymentSchemaReady);
    let paymentMethodChangeBlockedReason = null;
    if (isCustomOrder && orderPaymentView.next_payment_stage === 'balance' && orderPaymentView.can_change_payment_method) {
        try {
            if (await findUnresolvedHandmadeBalanceEvent(db, orders[0])) {
                orderPaymentView.can_change_payment_method = false;
                paymentMethodChangeBlockedReason = 'Khoản chuyển khoản đang chờ đối soát; bạn chưa thể đổi phương thức.';
            }
        } catch {
            orderPaymentView.can_change_payment_method = false;
            paymentMethodChangeBlockedReason = 'Chưa thể xác minh tình trạng đối soát để đổi phương thức.';
        }
    }
    let paymentFullyPaid = false;
    try {
        const verifiedPayment = paymentState(orders[0], payments);
        paymentFullyPaid = verifiedPayment.paid === verifiedPayment.total;
    } catch { /* Inconsistent payment records must not enable customer reviews. */ }
    const transferQrEligible = (ordinaryTransfer ? orders[0].payment_method : orderPaymentView.next_payment_method) === 'bank_transfer'
        && !['cancelled', 'canceled'].includes(orders[0].order_status)
        && (ordinaryTransfer ? ordinaryTransfer.can_pay : Boolean(orderPaymentView.next_payment_stage && !orderPaymentView.payment_blocked_reason));
    const reportPayment = payments.find(payment => payment.status !== 'paid') || payments[0];
    const transferReport = orders[0].custom_request_id == null && orders[0].payment_method === 'bank_transfer' && reportPayment
        ? await readLatestReport(db, { orderId: orders[0].id, paymentId: reportPayment.id })
        : { available: true, report: null };
    let loyaltyPoints = null;
    try {
        const [pointRows] = await db.execute(`SELECT environment,points_delta FROM loyalty_point_transactions
            WHERE order_id=? AND transaction_type='earn' LIMIT 1`, [orders[0].id]);
        const environment = pointRows[0]?.environment || loyaltyService.environment();
        const [settingRows] = await db.execute(`SELECT earning_step_amount,points_per_step FROM loyalty_settings
            WHERE environment=? AND is_active=1 LIMIT 1`, [environment]);
        const netItems = cents(orders[0].subtotal) - cents(orders[0].discount_amount || '0.00');
        const estimated = settingRows[0] && netItems > 0n
            ? calculateEarnedPoints(netItems, settingRows[0].earning_step_amount, settingRows[0].points_per_step) : 0;
        loyaltyPoints = { environment, estimated, earned: pointRows[0] ? Number(pointRows[0].points_delta) : 0 };
    } catch (error) {
        // Loyalty is an optional read-model addition; never turn a successful order read
        // or post-commit checkout response into a failure if its tables are unavailable.
        loyaltyPoints = null;
    }
    const toPublicPayment = (payment) => {
        const { confirmation_key: confirmationKey, ...publicPayment } = payment;
        return {
            ...publicPayment,
            is_simulated_confirmation: Boolean(confirmationKey?.startsWith('sim_')
                && simulationSystemUserId
                && String(payment.confirmed_by) === simulationSystemUserId),
            method_label: paymentMethodLabels[payment.payment_method] || payment.payment_method,
            status_label: getOrderPaymentStatusLabel(orders[0], payment.status)
        };
    };

    return {
        ...orders[0],
        note: stripBuyNowMarker(orders[0].note),
        bank_transfer_config: transferQrEligible ? getPublicBankTransferQrConfig() : null,
        ...orderPaymentView,
        payment_method_change_blocked_reason: paymentMethodChangeBlockedReason,
        payment_fully_paid: paymentFullyPaid,
        loyalty_points: loyaltyPoints,
        ordinary_transfer: ordinaryTransfer,
        transfer_report: { ...transferReport,
            can_report: Boolean(transferQrEligible && transferReport.available
                && !['reported', 'confirmed'].includes(transferReport.report?.status)) },
        deposit_required: isCustomOrder,
        deposit_amount: depositAmount,
        deposit_paid: isCustomOrder && paidCents >= depositCents(orders[0].subtotal),
        paid_amount: paidAmount,
        remaining_amount: decimal(totalCents > paidCents ? totalCents - paidCents : 0n),
        order_status_label: getOrderStatusLabel(orders[0]),
        items: items.map((item) => ({
            ...item,
            review: item.review_id ? {
                id: item.review_id,
                rating: Number(item.review_rating),
                comment: item.review_comment,
                created_at: item.review_created_at
            } : null
        })),
        payment: payments[0] ? toPublicPayment(payments[0]) : null,
        payments: payments.map(toPublicPayment),
        payment_method_label: paymentMethodLabels[orders[0].payment_method] || "Chưa chọn",
        payment_status_label: getOrderPaymentStatusLabel(orders[0]),
        cancel_request_status_label: cancelRequestStatusLabels[orders[0].cancel_request_status] || orders[0].cancel_request_status
    };
};

const normalizeCartItemIds = (cartItemIds) => {
    if (!Array.isArray(cartItemIds)) return [];

    return [...new Set(
        cartItemIds
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0)
    )];
};

const createOrder = (req, res) => createOrdinaryOrder(req, res, 'cart');
const createBuyNowOrder = (req, res) => createOrdinaryOrder(req, res, 'buy-now');

const createOrdinaryOrder = async (req, res, source) => {
    if (!Number.isSafeInteger(Number(req.user?.id)) || Number(req.user.id) <= 0) {
        return res.status(401).json({ success: false, message: 'Bạn cần đăng nhập để đặt hàng.' });
    }
    const connection = await db.getConnection();
    let transactionActive = false;
    try {
        const checkoutSchema = source === 'buy-now'
            ? await requireBuyNowCheckoutSchema(connection)
            : await requireOrdinaryCheckoutSchema(connection);
        const schemaMode = source === 'buy-now' ? checkoutSchema.mode : checkoutSchema;
        let coordinateState = { available: false };
        try { coordinateState = await coordinateColumnsState(connection, 'orders'); } catch { /* Text-only checkout remains available on older or uninspected schemas. */ }
        const voucherState = await voucherOrderColumnsState(connection);
        const voucherFeatures = voucherState ? await voucherFeatureState(connection) : { shipping_discount: false, customer_usage_limit: false };
        const { receiver_name, receiver_phone, shipping_address, payment_method = 'cod', note, cart_item_ids, voucher_code,
            product_id, quantity, idempotency_key } = req.body || {};
        if (voucher_code != null && typeof voucher_code !== 'string') {
            return res.status(400).json({ success: false, message: 'Mã giảm giá không hợp lệ.' });
        }
        const requestedVoucherCode = typeof voucher_code === 'string' ? voucher_code.trim() : '';
        const coordinates = readCoordinatePair(req.body || {});
        if (coordinateRequestPresent(req.body || {})
            && (!coordinateState.available || !(await deliveryCoordinateCapability(connection)))) {
            return res.status(503).json({ success: false, message: 'Lưu vị trí giao hàng chưa sẵn sàng. Bạn có thể tiếp tục đặt hàng với địa chỉ dạng chữ.' });
        }
        // Both methods pay the full ordinary order; Handmade remains on its own guarded path.
        if (!['cod', 'bank_transfer'].includes(payment_method)) return res.status(400).json({ success: false, message: 'Phương thức thanh toán không hợp lệ.' });
        const initialStatus = getInitialPaymentStatus(payment_method);
        if ([receiver_name, receiver_phone, shipping_address].some(value => typeof value !== 'string' || !value.trim())
            || receiver_name.trim().length > 150 || receiver_phone.trim().length > 30
            || (note != null && typeof note !== 'string')) {
            return res.status(400).json({ success: false, message: 'Thông tin nhận hàng không hợp lệ.' });
        }
        const normalizedNote = typeof note === 'string' ? note.trim() : '';
        let selectedIds = [];
        let buyNowProductId = 0;
        let buyNowQuantity = 0;
        if (source === 'buy-now') {
            buyNowProductId = Number(product_id);
            buyNowQuantity = Number(quantity);
            if (!Number.isSafeInteger(buyNowProductId) || buyNowProductId < 1
                || !Number.isSafeInteger(buyNowQuantity) || buyNowQuantity < 1
                || typeof idempotency_key !== 'string' || !/^[A-Za-z0-9_-]{20,80}$/.test(idempotency_key)) {
                return res.status(400).json({ success: false, message: 'Thông tin mua ngay không hợp lệ. Vui lòng quay lại sản phẩm và thử lại.' });
            }
            const finalNote = noteWithBuyNowMarker(normalizedNote, idempotency_key);
            const length = noteLength(finalNote);
            const unsupportedSupplementaryCharacter = checkoutSchema.noteCharacterSet !== 'utf8mb4'
                && Array.from(finalNote).some(character => character.codePointAt(0) > 0xFFFF);
            if (unsupportedSupplementaryCharacter || length.characters > checkoutSchema.noteMaxCharacters
                || length.bytes > checkoutSchema.noteMaxBytes) {
                return res.status(400).json({ success: false, message: 'Ghi chú vượt giới hạn lưu hoặc chứa ký tự không hỗ trợ. Vui lòng rút ngắn hay chỉnh lại ghi chú.' });
            }
        } else {
            selectedIds = normalizeCartItemIds(cart_item_ids);
            if (!Array.isArray(cart_item_ids) || !selectedIds.length || cart_item_ids.some(id => !Number.isSafeInteger(Number(id)) || Number(id) <= 0)) {
                return res.status(400).json({ success: false, message: 'Vui lòng chọn sản phẩm hợp lệ từ giỏ hàng.' });
            }
        }
        await connection.beginTransaction();
        transactionActive = true;
        let cartId = null;
        let items = [];
        if (source === 'buy-now') {
            // Serialize same-customer Buy Now requests so the durable marker lookup is race-safe.
            const [users] = await connection.execute('SELECT id FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [req.user.id]);
            if (!users.length) throw Object.assign(new Error('Không tìm thấy tài khoản đặt hàng.'), { status: 401 });
            const marker = buyNowMarker(idempotency_key);
            const coordinateSelect = coordinateState.available ? ', shipping_latitude, shipping_longitude' : '';
            const voucherSelect = voucherState
                ? `, voucher_id, voucher_code, discount_amount${voucherFeatures.shipping_discount ? ', shipping_discount_amount' : ', 0.00 AS shipping_discount_amount'}`
                : ', NULL AS voucher_id, NULL AS voucher_code, 0.00 AS discount_amount, 0.00 AS shipping_discount_amount';
            const [priorOrders] = await connection.execute(`SELECT id, user_id, receiver_name, receiver_phone, shipping_address,
                payment_method, note${coordinateSelect}${voucherSelect} FROM orders WHERE user_id = ?
                AND BINARY RIGHT(note, CHAR_LENGTH(?)) = BINARY ? ORDER BY id DESC LIMIT 2 FOR UPDATE`,
            [req.user.id, marker, marker]);
            if (priorOrders.length > 1) throw Object.assign(new Error('Không thể xác minh lần mua trước. Vui lòng liên hệ shop trước khi thử lại.'), { status: 409 });
            if (priorOrders.length === 1) {
                const prior = priorOrders[0];
                const [priorItems] = await connection.execute('SELECT product_id, quantity FROM order_items WHERE order_id = ? FOR UPDATE', [prior.id]);
                const matches = priorItems.length === 1
                    && Number(priorItems[0].product_id) === buyNowProductId
                    && Number(priorItems[0].quantity) === buyNowQuantity
                    && prior.receiver_name === receiver_name.trim()
                    && prior.receiver_phone === receiver_phone.trim()
                    && prior.shipping_address === shipping_address.trim()
                    && (!coordinateState.available || ((prior.shipping_latitude == null ? null : Number(prior.shipping_latitude)) === coordinates.latitude
                        && (prior.shipping_longitude == null ? null : Number(prior.shipping_longitude)) === coordinates.longitude))
                    && prior.payment_method === payment_method
                    && String(prior.voucher_code || '') === requestedVoucherCode.toUpperCase()
                    && (stripBuyNowMarker(prior.note) || '') === normalizedNote;
                if (!matches) throw Object.assign(new Error('Mã gửi đơn đã được dùng cho thông tin khác. Hãy tải lại trang sản phẩm để bắt đầu lượt mua mới.'), { status: 409 });
                await connection.rollback();
                transactionActive = false;
                const existingOrder = await getOrderDetailById(prior.id, req.user.id);
                if (!existingOrder) throw Object.assign(new Error('Đã có đơn từ lần gửi trước nhưng chưa thể tải chi tiết. Hãy kiểm tra mục Đơn hàng.'), { status: 409 });
                return res.status(200).json({ success: true, message: 'Đơn hàng đã được tạo ở lần gửi trước.', data: existingOrder });
            }

            const [products] = await connection.execute(`SELECT id AS product_id, name, price, stock_quantity, status
                FROM products WHERE id = ? LIMIT 1 FOR UPDATE`, [buyNowProductId]);
            if (!products.length || products[0].status !== 'active') throw Object.assign(new Error('Sản phẩm không tồn tại hoặc đang ngừng bán.'), { status: 404 });
            items = [{ ...products[0], quantity: buyNowQuantity, cart_item_id: null }];
        } else {
            // Serialize checkout on the owner's cart BEFORE locking/consuming its selected item IDs.
            const [carts] = await connection.execute('SELECT id FROM carts WHERE user_id = ? LIMIT 1 FOR UPDATE', [req.user.id]);
            if (!carts.length) throw Object.assign(new Error('Giỏ hàng đang trống.'), { status: 400 });
            cartId = carts[0].id;
            const placeholders = selectedIds.map(() => '?').join(', ');
            const [cartItems] = await connection.execute(`SELECT ci.id AS cart_item_id, ci.quantity,
                p.id AS product_id, p.name, p.price, p.stock_quantity, p.status
                FROM cart_items ci JOIN products p ON p.id = ci.product_id
                WHERE ci.cart_id = ? AND ci.id IN (${placeholders}) ORDER BY p.id, ci.id FOR UPDATE`, [cartId, ...selectedIds]);
            if (cartItems.length !== selectedIds.length) throw Object.assign(new Error('Sản phẩm không thuộc giỏ hàng của bạn, đã được đặt hoặc không còn tồn tại. Hãy kiểm tra đơn hàng trước khi thử lại.'), { status: 409 });
            items = cartItems;
        }
        let subtotalCents = 0n;
        const itemTotals = [];
        for (const item of items) {
            const quantity = Number(item.quantity), stock = Number(item.stock_quantity);
            if (item.status !== 'active' || !Number.isSafeInteger(quantity) || quantity < 1
                || !Number.isSafeInteger(stock) || stock < quantity) {
                throw Object.assign(new Error('Sản phẩm ngừng bán, số lượng không hợp lệ hoặc không đủ tồn kho.'), { status: 400 });
            }
            let price;
            try { price = cents(item.price); } catch { throw Object.assign(new Error('Giá sản phẩm cần được kiểm tra.'), { status: 409 }); }
            if (price <= 0n) throw Object.assign(new Error('Giá sản phẩm không hợp lệ.'), { status: 409 });
            itemTotals.push(price * BigInt(quantity)); subtotalCents += itemTotals[itemTotals.length - 1];
        }
        const appliedVoucher = requestedVoucherCode
            ? await lockVoucherForOrder(connection, requestedVoucherCode, subtotalCents,
                { userId: req.user.id, shippingFeeCents: cents(SHIPPING_FEE) })
            : { id: null, code: null, discountCents: 0n, shippingDiscountCents: 0n };
        const discountCents = appliedVoucher.discountCents;
        const shippingDiscountCents = appliedVoucher.shippingDiscountCents || 0n;
        const subtotal = decimal(subtotalCents), shippingFee = decimal(cents(SHIPPING_FEE)),
            discountAmount = decimal(discountCents), shippingDiscountAmount = decimal(shippingDiscountCents),
            totalAmount = decimal(subtotalCents - discountCents + cents(SHIPPING_FEE) - shippingDiscountCents);
        try { cents(totalAmount); } catch { throw Object.assign(new Error('Tổng giá trị đơn vượt giới hạn được hỗ trợ.'), { status: 400 }); }
        const coordinateInsertColumns = coordinateState.available ? ', shipping_latitude, shipping_longitude' : '';
        const coordinateInsertValues = coordinateState.available ? ', ?, ?' : '';
        const voucherInsertColumns = appliedVoucher.id != null ? ', voucher_id, voucher_code, discount_amount' : '';
        const voucherInsertValues = appliedVoucher.id != null ? ', ?, ?, ?' : '';
        const shippingDiscountInsertColumns = voucherFeatures.shipping_discount ? ', shipping_discount_amount' : '';
        const shippingDiscountInsertValues = voucherFeatures.shipping_discount ? ', ?' : '';
        const insertValues = [req.user.id, 'TMP-' + require('node:crypto').randomUUID(), receiver_name.trim(), receiver_phone.trim(), shipping_address.trim(),
            subtotal, shippingFee, totalAmount, payment_method, initialStatus,
            source === 'buy-now' ? noteWithBuyNowMarker(normalizedNote, idempotency_key) : (normalizedNote || null)];
        if (coordinateState.available) insertValues.push(coordinates.latitude, coordinates.longitude);
        if (appliedVoucher.id != null) insertValues.push(appliedVoucher.id, appliedVoucher.code, discountAmount);
        if (voucherFeatures.shipping_discount) insertValues.push(shippingDiscountAmount);
        const [created] = await connection.execute(`INSERT INTO orders
            (user_id, custom_request_id, order_code, receiver_name, receiver_phone, shipping_address,
            subtotal, shipping_fee, total_amount, payment_method, payment_status, order_status, note${coordinateInsertColumns}${voucherInsertColumns}${shippingDiscountInsertColumns})
            VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?${coordinateInsertValues}${voucherInsertValues}${shippingDiscountInsertValues})`, insertValues);
        const orderId = created.insertId, orderCode = formatOrderCode(orderId);
        await connection.execute('UPDATE orders SET order_code = ? WHERE id = ?', [orderCode, orderId]);
        if (source === 'buy-now') {
            const expectedNote = noteWithBuyNowMarker(normalizedNote, idempotency_key);
            const [storedRows] = await connection.execute('SELECT note FROM orders WHERE id = ? FOR UPDATE', [orderId]);
            if (storedRows.length !== 1 || storedRows[0].note !== expectedNote) {
                throw Object.assign(new Error('Không thể lưu đầy đủ mã chống gửi trùng. Đơn chưa được tạo.'), { status: 503 });
            }
        }
        for (let index = 0; index < items.length; index++) {
            const item = items[index];
            await connection.execute(`INSERT INTO order_items (order_id, product_id, product_name, price, quantity, subtotal)
                VALUES (?, ?, ?, ?, ?, ?)`, [orderId, item.product_id, item.name, item.price, item.quantity, decimal(itemTotals[index])]);
            // Status is calculated from original stock, before the subtraction assignment.
            const [updated] = await connection.execute(`UPDATE products SET
                status = CASE WHEN stock_quantity - ? = 0 THEN 'out_of_stock' ELSE status END,
                stock_quantity = stock_quantity - ? WHERE id = ? AND stock_quantity >= ? AND status = 'active'`,
            [item.quantity, item.quantity, item.product_id, item.quantity]);
            if (updated.affectedRows !== 1) throw Object.assign(new Error('Tồn kho vừa thay đổi. Đơn chưa được tạo.'), { status: 409 });
        }
        const metadataColumns = schemaMode === 'multi' ? ', payment_stage' : '';
        const metadataValues = schemaMode === 'multi' ? ", 'full'" : '';
        await connection.execute(`INSERT INTO payments (order_id, payment_method, amount, status${metadataColumns})
            VALUES (?, ?, ?, ?${metadataValues})`, [orderId, payment_method, totalAmount, initialStatus]);
        if (source === 'cart') {
            const placeholders = selectedIds.map(() => '?').join(', ');
            const [removed] = await connection.execute(`DELETE FROM cart_items WHERE cart_id = ? AND id IN (${placeholders})`, [cartId, ...selectedIds]);
            if (removed.affectedRows !== selectedIds.length) throw Object.assign(new Error('Giỏ hàng vừa thay đổi. Vui lòng kiểm tra lại.'), { status: 409 });
        }
        await connection.commit(); transactionActive = false;
        void notifyAdmins({ type: 'ordinary_order_new', title: 'Có đơn hàng sản phẩm mới',
            message: `Đơn ${orderCode} đang chờ shop xử lý.`, targetUrl: `/admin/orders/${orderId}`,
            dedupeKey: `ordinary-order:${orderId}:created` });
        // Return the committed result directly: a later detail-read failure must not report checkout as failed.
        return res.status(201).json({ success: true, message: 'Đặt hàng thành công. Chưa ghi nhận thanh toán.',
            data: { id: orderId, order_code: orderCode, custom_request_id: null, subtotal, shipping_fee: shippingFee,
                total_amount: totalAmount, voucher_id: appliedVoucher.id, voucher_code: appliedVoucher.code,
                discount_amount: discountAmount, shipping_discount_amount: shippingDiscountAmount,
                payment_method, payment_status: initialStatus, order_status: 'pending',
                paid_amount: '0.00', remaining_amount: totalAmount, payment_schema_ready: schemaMode === 'multi',
                shipping_latitude: coordinates.latitude, shipping_longitude: coordinates.longitude,
                bank_transfer_config: payment_method === 'bank_transfer'
                    ? { mode: getPublicBankTransferQrConfig().mode }
                    : null } });
    } catch (error) {
        if (transactionActive) await connection.rollback();
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error('Ordinary checkout error:', error.code || error.message);
        return res.status(500).json({ success: false, message: 'Chưa xác định được kết quả đặt hàng. Hãy kiểm tra mục Đơn hàng trước khi thử lại với cùng sản phẩm đã chọn.' });
    } finally { connection.release(); }
};

const createOrderFromCustomRequest = async (req, res) => {
    const connection = await db.getConnection();

    try {
        await requirePaymentSchema(connection);
        if (!req.user || req.user.role !== "admin") {
            return res.status(403).json({
                success: false,
                message: "Bạn không có quyền tạo đơn hàng từ yêu cầu Handmade"
            });
        }

        const { receiver_name, receiver_phone, shipping_address, note } = req.body;
        const validationError = validateCheckoutPayload({ receiver_name, receiver_phone, shipping_address, payment_method: "cod" });

        if (validationError) {
            return res.status(400).json({ success: false, message: validationError });
        }

        await connection.beginTransaction();

        const [requests] = await connection.execute(
            `SELECT cr.id, cr.request_code, cr.user_id, cr.title, cr.status,
                    u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone
             FROM custom_requests cr
             JOIN users u ON u.id = cr.user_id
             WHERE cr.id = ?
             LIMIT 1
             FOR UPDATE`,
            [req.params.id]
        );

        if (requests.length === 0) {
            await connection.rollback();
            return res.status(404).json({ success: false, message: "Không tìm thấy yêu cầu Handmade" });
        }

        const customRequest = requests[0];

        const [existingOrders] = await connection.execute(
            `SELECT id, order_code, order_status, total_amount
             FROM orders
             WHERE custom_request_id = ?
             LIMIT 1`,
            [customRequest.id]
        );

        if (existingOrders.length > 0) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Yêu cầu này đã được chuyển thành đơn hàng.",
                data: existingOrders[0]
            });
        }

        if (customRequest.status !== "quotation_confirmed") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Chỉ yêu cầu đã xác nhận báo giá mới có thể tạo đơn hàng"
            });
        }

        const [quotations] = await connection.execute(
            `SELECT id, quotation_code, unit_price, quantity, shipping_fee, total_amount, status
             FROM quotations
             WHERE custom_request_id = ? AND status = 'confirmed'
             ORDER BY confirmed_at DESC, id DESC
             LIMIT 1
             FOR UPDATE`,
            [customRequest.id]
        );

        if (quotations.length === 0) {
            await connection.rollback();
            return res.status(400).json({ success: false, message: "Yêu cầu chưa có báo giá đã xác nhận" });
        }

        const quotation = quotations[0];
        const { quantity, subtotal, shippingFee, totalAmount, depositAmount } = calculateHandmadeOrderMoney(quotation);
        const itemName = customRequest.title || `Sản phẩm Handmade theo yêu cầu - ${customRequest.request_code}`;
        const orderNote = [
            `Đơn hàng từ yêu cầu Handmade ${customRequest.request_code}`,
            `Báo giá ${quotation.quotation_code}`,
            `Khách đặt cọc 50% tiền hàng: ${Number(depositAmount).toLocaleString("vi-VN")}đ`,
            note ? note.trim() : null
        ].filter(Boolean).join("\n");

        const [orderResult] = await connection.execute(
            `INSERT INTO orders
                (user_id, custom_request_id, order_code, receiver_name, receiver_phone,
                 shipping_address, subtotal, shipping_fee, total_amount, payment_method,
                 payment_status, order_status, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                customRequest.user_id,
                customRequest.id,
                `TEMP-${Date.now()}`,
                receiver_name.trim(),
                receiver_phone.trim(),
                shipping_address.trim(),
                subtotal,
                shippingFee,
                totalAmount,
                "bank_transfer",
                "pending",
                "pending",
                orderNote
            ]
        );

        const orderId = orderResult.insertId;
        const orderCode = formatOrderCode(orderId);

        await connection.execute(
            "UPDATE orders SET order_code = ? WHERE id = ?",
            [orderCode, orderId]
        );

        await connection.execute(
            `INSERT INTO order_items
                (order_id, product_id, product_name, price, quantity, subtotal)
             VALUES (?, NULL, ?, ?, ?, ?)`,
            [orderId, itemName, quotation.unit_price, quotation.quantity, subtotal]
        );

        await connection.execute(
            `INSERT INTO payments (order_id, payment_method, amount, status, payment_stage)
             VALUES (?, 'bank_transfer', ?, 'pending', 'deposit')`,
            [orderId, depositAmount]
        );

        await connection.execute(
            "UPDATE custom_requests SET status = 'converted_to_order' WHERE id = ?",
            [customRequest.id]
        );

        await connection.commit();

        void createForUser({ userId: customRequest.user_id, type: 'handmade_order_created', title: 'Đơn handmade đã được tạo',
            message: 'Shop đã tạo đơn từ mẫu và báo giá bạn xác nhận.', targetUrl: `/orders/${orderId}`,
            dedupeKey: `handmade-order:${orderId}:created` });

        const order = await getOrderDetailById(orderId);

        return res.status(201).json({
            success: true,
            message: "Đã tạo đơn hàng từ yêu cầu Handmade",
            data: order
        });
    } catch (error) {
        await connection.rollback();
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error("Create custom request order error:", error);

        if (error && error.code === "ER_DUP_ENTRY") {
            return res.status(400).json({
                success: false,
                message: "Yêu cầu này đã được chuyển thành đơn hàng."
            });
        }

        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi tạo đơn hàng từ yêu cầu Handmade"
        });
    } finally {
        connection.release();
    }
};
const selectPaymentMethodForMyOrder = async (req, res) => {
    const connection = await db.getConnection();

    try {
        await requirePaymentSchema(connection);
        const { payment_method } = req.body;

        if (!["cod", "bank_transfer"].includes(payment_method)) {
            return res.status(400).json({ success: false, message: "Phương thức thanh toán không hợp lệ" });
        }

        await connection.beginTransaction();

        const [orders] = await connection.execute(
            `SELECT *
             FROM orders
             WHERE id = ? AND user_id = ?
             LIMIT 1
             FOR UPDATE`,
            [req.params.id, req.user.id]
        );

        if (orders.length === 0) {
            await connection.rollback();
            return res.status(404).json({ success: false, message: "Không tìm thấy đơn hàng" });
        }

        const order = orders[0];

        if (order.order_status === 'cancelled') {
            throw Object.assign(new Error('Đơn đã hủy không thể chọn phương thức thanh toán hoặc tạo khoản thanh toán mới.'), { status: 409 });
        }
        if (order.custom_request_id) {
            if (order.payment_method !== 'bank_transfer') {
                throw Object.assign(new Error('Khoản đặt cọc Handmade phải được thanh toán bằng chuyển khoản.'), { status: 409 });
            }
            if (order.cancel_request_status === 'pending'
                || ['shipping', 'delivered', 'completed', 'cancelled', 'canceled'].includes(order.order_status)) {
                throw Object.assign(new Error('Không thể đổi phương thức phần còn lại ở trạng thái hiện tại.'), { status: 409 });
            }
            const [handmadePayments] = await connection.execute(
                'SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [order.id]);
            let state;
            try { state = paymentState(order, handmadePayments); }
            catch { throw Object.assign(new Error('Thông tin thanh toán cần được cửa hàng đối soát.'), { status: 409 }); }
            if (state.stage !== 'balance' || state.paid !== state.deposit || order.payment_status !== 'deposit_paid') {
                throw Object.assign(new Error('Chỉ có thể chọn phương thức cho phần còn lại sau khi đã xác nhận tiền cọc.'), { status: 409 });
            }
            if (state.pending && (state.pending.payment_stage !== 'balance'
                || !['pending', 'unpaid'].includes(state.pending.status))) {
                throw Object.assign(new Error('Khoản thanh toán hiện tại cần được cửa hàng đối soát.'), { status: 409 });
            }
            if (await findUnresolvedHandmadeBalanceEvent(connection, order)) {
                throw Object.assign(new Error('Khoản chuyển khoản đang chờ đối soát; chưa thể đổi phương thức thanh toán.'), { status: 409 });
            }
            if (state.pending) {
                if (state.pending.payment_method !== payment_method) {
                    const [updated] = await connection.execute(
                        `UPDATE payments SET payment_method = ?
                         WHERE id = ? AND order_id = ? AND payment_stage = 'balance' AND status IN ('pending','unpaid')`,
                        [payment_method, state.pending.id, order.id]);
                    if (updated.affectedRows !== 1) {
                        throw Object.assign(new Error('Khoản thanh toán vừa thay đổi. Vui lòng tải lại đơn hàng.'), { status: 409 });
                    }
                }
            } else {
                await connection.execute(
                    `INSERT INTO payments (order_id, payment_method, amount, status, payment_stage)
                     VALUES (?, ?, ?, ?, 'balance')`,
                    [order.id, payment_method, decimal(state.amount), payment_method === 'bank_transfer' ? 'pending' : 'unpaid']);
            }
            await connection.commit();
            const updatedOrder = await getOrderDetailById(order.id, req.user.id);
            return res.json({ success: true, message: 'Đã cập nhật phương thức thanh toán phần còn lại', data: updatedOrder });
        }
        if (['paid', 'deposit_paid'].includes(order.payment_status)) {
            await connection.rollback();
            return res.status(400).json({ success: false, message: "Đơn hàng đã thanh toán, không thể đổi phương thức" });
        }

        const [payments] = await connection.execute(
            "SELECT id, status FROM payments WHERE order_id = ? LIMIT 1 FOR UPDATE",
            [order.id]
        );

        if (payments.length > 0 || order.payment_method) {
            await connection.rollback();
            return res.status(400).json({ success: false, message: "Đơn hàng đã có phương thức thanh toán" });
        }

        const paymentStatus = getInitialPaymentStatus(payment_method);

        await connection.execute(
            "UPDATE orders SET payment_method = ?, payment_status = ? WHERE id = ?",
            [payment_method, paymentStatus, order.id]
        );

        const paymentAmount = order.custom_request_id
            ? getCustomOrderDepositAmount(order.subtotal)
            : order.total_amount;

        await connection.execute(
            `INSERT INTO payments (order_id, payment_method, amount, status, payment_stage)
             VALUES (?, ?, ?, ?, ?)`,
            [order.id, payment_method, paymentAmount, paymentStatus, order.custom_request_id ? 'deposit' : 'full']
        );

        await connection.commit();

        const updatedOrder = await getOrderDetailById(order.id, req.user.id);
        return res.json({ success: true, message: "Đã chọn phương thức thanh toán", data: updatedOrder });
    } catch (error) {
        await connection.rollback();
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error("Select payment method error:", error);
        return res.status(500).json({ success: false, message: "Có lỗi hệ thống khi chọn phương thức thanh toán" });
    } finally {
        connection.release();
    }
};

const confirmOrderPayment = async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, message: 'Bạn không có quyền xác nhận thanh toán.' });
    try {
        const result = await confirmPayment(db, { orderId: req.params.id, adminId: req.user.id, body: req.body });
        const order = await getOrderDetailById(req.params.id);
        if (!result.replayed && order) void createForUser({ userId: order.user_id, type: 'payment_confirmed', title: 'Shop đã xác nhận thanh toán',
            message: order.custom_request_id ? 'Shop đã xác nhận một khoản thanh toán cho đơn handmade.'
                : order.payment_method === 'cod' ? 'Shop đã xác nhận đã thu đủ tiền COD.'
                    : 'Shop đã xác nhận đã nhận đủ tiền chuyển khoản.',
            targetUrl: `/orders/${order.id}`, dedupeKey: `payment:${order.id}:${req.body.payment_scope}:confirmed` });
        if (!result.replayed && order?.order_status === 'completed') void createForUser({ userId: order.user_id, type: 'order_completed',
            title: 'Đơn hàng đã hoàn tất', message: 'Shop đã xác nhận đã thu đủ tiền cho đơn hàng.', targetUrl: `/orders/${order.id}`,
            dedupeKey: `order:${order.id}:status:completed` });
        return res.json({ success: true, replayed: result.replayed,
            message: result.replayed ? 'Lần xác nhận này đã được ghi nhận trước đó.' : 'Đã xác nhận thực nhận tiền.', data: order });
    } catch (error) {
        if (!error.status) console.error('Confirm payment error:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false,
            message: error.status ? error.message : 'Không thể xác nhận thanh toán. Có thể gửi lại cùng mã xác nhận.' });
    }
};

const confirmOrdinaryTransferPayment = async (req, res) => {
    try {
        const result = await require('../services/ordinaryTransferService').confirmOrdinaryTransfer(db, { orderId: req.params.id, user: req.user, body: req.body });
        if (!result.replayed) {
            const order = await getOrderDetailById(result.order_id);
            if (order) void createForUser({ userId: order.user_id, type: 'payment_confirmed', title: 'Shop đã xác nhận chuyển khoản',
                message: 'Đơn hàng đã chuyển sang bước chờ lấy hàng.', targetUrl: `/orders/${order.id}`,
                dedupeKey: `ordinary-transfer:${result.payment_id}:confirmed` });
        }
        return res.json({ success: true, ...result, message: result.replayed ? 'Khoản chuyển khoản này đã được xác nhận trước đó.' : 'Đã xác nhận thực nhận tiền chuyển khoản.' });
    } catch (error) {
        if (!error.status) console.error('Ordinary transfer confirmation:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Chưa xác định được kết quả. Hãy tải lại đơn và kiểm tra đúng payment trước khi xác nhận lại.' });
    }
};

const getMyOrders = async (req, res) => {
    try {
        const [orders] = await db.execute(
            `SELECT o.id, o.custom_request_id, o.order_code, o.subtotal, o.shipping_fee, o.total_amount,
                    o.payment_method, o.payment_status, o.order_status, o.created_at, o.updated_at,
                    cr.request_code AS custom_request_code
             FROM orders o
             LEFT JOIN custom_requests cr ON cr.id = o.custom_request_id
             WHERE o.user_id = ?
             ORDER BY o.created_at DESC`,
            [req.user.id]
        );

        return res.json({
            success: true,
            data: orders.map((order) => ({
                ...order,
                order_status_label: getOrderStatusLabel(order)
            }))
        });
    } catch (error) {
        console.error("Get my orders error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy đơn hàng"
        });
    }
};

const getMyOrderDetail = async (req, res) => {
    try {
        const order = await getOrderDetailById(req.params.id, req.user.id);

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy đơn hàng"
            });
        }

        return res.json({
            success: true,
            data: order
        });
    } catch (error) {
        console.error("Get my order detail error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy chi tiết đơn hàng"
        });
    }
};

const reportOrdinaryTransfer = async (req, res) => {
    if (req.user?.role !== 'customer') return res.status(403).json({ success: false, message: 'Chỉ khách hàng sở hữu đơn mới được báo chuyển khoản.' });
    try {
        const result = await submitTransferReport(db, { orderId: req.params.id, userId: req.user.id });
        return res.json({ success: true, ...result,
            message: result.simulated
                ? 'Thanh toán mô phỏng đã được xác nhận. Đây không phải giao dịch ngân hàng đã đối soát.'
                : result.replayed ? 'Shop đã nhận thông báo chuyển khoản của bạn.' : 'Đã gửi thông báo chuyển khoản cho cửa hàng.' });
    } catch (error) {
        if (!error.status) console.error('Ordinary transfer report failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || 500).json({ success: false,
            message: error.status ? error.message : 'Không thể gửi thông báo chuyển khoản. Vui lòng thử lại.' });
    }
};

const reportHandmadeBalanceTransfer = async (req, res) => {
    if (req.user?.role !== 'customer') return res.status(403).json({ success: false, message: 'Chỉ khách hàng sở hữu đơn mới được báo chuyển khoản.' });
    try {
        const result = await submitHandmadeBalanceTransfer(db, { orderId: req.params.id, userId: req.user.id });
        return res.status(result.simulated ? 200 : 202).json({ success: true, ...result,
            message: result.simulated ? 'Thanh toán phần còn lại đã thành công (Demo).' : 'Đã gửi thông báo chuyển khoản cho cửa hàng.' });
    } catch (error) {
        if (!error.status) console.error('Handmade balance transfer report failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || 500).json({ success: false,
            message: error.status ? error.message : 'Không thể gửi thông báo chuyển khoản. Vui lòng thử lại.' });
    }
};

// Always lock the order first, then receipts (same order as payment confirmation).
// Uses only legacy columns: cancellation protection works BEFORE payment migration.
const cancellationError = (message) => Object.assign(new Error(message), { status: 409 });
const cancelRequestOrderStatuses = ['pending', 'confirmed', 'processing', 'ready', 'shipping'];
const getPaidReceiptsForCancellation = async (connection, orderId) => {
    const [rows] = await connection.execute(
        "SELECT id, amount FROM payments WHERE order_id = ? AND status = 'paid' ORDER BY id FOR UPDATE", [orderId]
    );
    // Existence matters: even an anomalous paid amount must not enter unpaid cancellation.
    return rows;
};
const requireUnpaidCancellation = async (connection, order) => {
    const receipts = await getPaidReceiptsForCancellation(connection, order.id);
    if (receipts.length || ['deposit_paid', 'paid'].includes(order.payment_status)) {
        throw cancellationError(order.custom_request_id
            ? 'Đơn đã có thanh toán hoặc cần đối soát. Vui lòng gửi yêu cầu hủy để admin kiểm tra.'
            : 'Đơn đã có thanh toán hoặc cần đối soát. Chưa hỗ trợ hủy trực tiếp an toàn; vui lòng liên hệ shop.');
    }
    if (order.order_status !== 'pending' || order.cancel_request_status === 'pending') {
        throw cancellationError('Chỉ được hủy trực tiếp đơn chờ xác nhận và không có yêu cầu hủy đang xử lý.');
    }
};
const restoreCancelledOrderStock = async (connection, orderId) => {
    const [items] = await connection.execute(
        'SELECT product_id, quantity FROM order_items WHERE order_id = ? AND product_id IS NOT NULL', [orderId]
    );
    for (const item of items) await connection.execute(
        `UPDATE products SET stock_quantity = stock_quantity + ?,
         status = CASE WHEN status = 'out_of_stock' THEN 'active' ELSE status END WHERE id = ?`,
        [item.quantity, item.product_id]
    );
};

const cancelMyOrder = async (req, res) => {
    const connection = await db.getConnection();

    try {
        await connection.beginTransaction();

        const [orders] = await connection.execute(
            `SELECT id, user_id, order_code, custom_request_id, payment_status, order_status, cancel_request_status
             FROM orders
             WHERE id = ? AND user_id = ?
             LIMIT 1
             FOR UPDATE`,
            [req.params.id, req.user.id]
        );

        if (orders.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy đơn hàng"
            });
        }

        await requireUnpaidCancellation(connection, orders[0]);
        await restoreCancelledOrderStock(connection, orders[0].id);

        await connection.execute(
            `UPDATE orders
             SET order_status = 'cancelled',
                 cancel_request_status = 'accepted',
                 cancel_request_reason = COALESCE(cancel_request_reason, 'Khách hủy đơn trước khi xác nhận'),
                 cancel_requested_at = COALESCE(cancel_requested_at, NOW()),
                 cancel_request_decided_at = NOW()
             WHERE id = ?`,
            [req.params.id]
        );

        await connection.commit();

        void createForUser({ userId: orders[0].user_id, type: 'order_cancelled', title: 'Đơn hàng đã được hủy',
            message: 'Đơn hàng của bạn đã được hủy trước khi shop nhận tiền.', targetUrl: `/orders/${orders[0].id}`,
            dedupeKey: `order:${orders[0].id}:cancelled` });
        void notifyAdmins({ type: 'order_cancelled', title: 'Khách đã hủy đơn hàng',
            message: `Đơn ${orders[0].order_code || req.params.id} đã được hủy trước khi nhận tiền.`,
            targetUrl: `/admin/orders/${orders[0].id}`, dedupeKey: `order:${orders[0].id}:customer-cancelled` });

        return res.json({
            success: true,
            message: "Hủy đơn hàng thành công"
        });
    } catch (error) {
        await connection.rollback();
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error("Cancel order error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi hủy đơn hàng"
        });
    } finally {
        connection.release();
    }
};

const requestCancelMyOrder = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

        if (!reason) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập lý do muốn hủy đơn"
            });
        }

        await connection.beginTransaction();

        const [orders] = await connection.execute(
            `SELECT id, user_id, custom_request_id, order_status, cancel_request_status
             FROM orders
             WHERE id = ? AND user_id = ?
             LIMIT 1
             FOR UPDATE`,
            [req.params.id, req.user.id]
        );

        if (orders.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy đơn hàng"
            });
        }

        const order = orders[0];

        if (!order.custom_request_id) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Chức năng này chỉ áp dụng cho đơn Handmade đã đặt cọc"
            });
        }

        if (!cancelRequestOrderStatuses.includes(order.order_status)) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Không thể yêu cầu hủy đơn đã hủy, đã giao hoặc đã hoàn thành"
            });
        }

        if (order.cancel_request_status === "pending") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Đơn hàng đã có yêu cầu hủy đang chờ xử lý"
            });
        }

        const paidRows = await getPaidReceiptsForCancellation(connection, order.id);

        if (paidRows.length === 0) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Đơn Handmade chưa có cọc có thể hủy trực tiếp khi còn chờ xác nhận"
            });
        }

        await connection.execute(
            `UPDATE orders
             SET cancel_request_status = 'pending',
                 cancel_request_reason = ?,
                 cancel_requested_at = NOW(),
                 cancel_request_decision_note = NULL,
                 cancel_request_decided_at = NULL,
                 cancel_request_decided_by = NULL
             WHERE id = ?`,
            [reason, order.id]
        );

        await connection.commit();

        void notifyAdmins({ type: 'handmade_cancel_requested', title: 'Khách gửi yêu cầu hủy đơn handmade',
            message: 'Cần kiểm tra khoản cọc và phản hồi yêu cầu hủy.', targetUrl: `/admin/orders/${order.id}`,
            dedupeKey: `handmade-cancel:${order.id}:requested` });

        const updatedOrder = await getOrderDetailById(order.id, req.user.id);
        return res.json({
            success: true,
            message: "Đã gửi yêu cầu hủy đơn. Admin sẽ kiểm tra tiền cọc và phản hồi.",
            data: updatedOrder
        });
    } catch (error) {
        await connection.rollback();
        console.error("Request cancel order error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi gửi yêu cầu hủy đơn"
        });
    } finally {
        connection.release();
    }
};

const resolveOrderCancelRequest = async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, message: 'Chỉ admin được xử lý yêu cầu hủy.' });
    const connection = await db.getConnection();

    try {
        const decision = req.body.decision;
        const decisionNote = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

        if (!["accepted", "rejected"].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: "Quyết định xử lý yêu cầu hủy không hợp lệ"
            });
        }

        if (!decisionNote) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập ghi chú xử lý yêu cầu hủy"
            });
        }

        await connection.beginTransaction();

        const [orders] = await connection.execute(
            `SELECT id, user_id, custom_request_id, order_status, cancel_request_status
             FROM orders
             WHERE id = ?
             LIMIT 1
             FOR UPDATE`,
            [req.params.id]
        );

        if (orders.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy đơn hàng"
            });
        }

        const order = orders[0];

        if (!order.custom_request_id) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Đơn này không phải đơn Handmade đặt riêng"
            });
        }

        if (order.cancel_request_status !== "pending") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Đơn hàng chưa có yêu cầu hủy đang chờ xử lý"
            });
        }

        if (!cancelRequestOrderStatuses.includes(order.order_status)) {
            throw cancellationError('Không xử lý hủy đơn đã hủy, đã giao hoặc đã hoàn thành.');
        }
        const paidRows = await getPaidReceiptsForCancellation(connection, order.id);
        if (!paidRows.length) throw cancellationError('Yêu cầu hủy không có khoản đã thu; cần đối soát trước khi xử lý.');
        if (decision === 'accepted') await restoreCancelledOrderStock(connection, order.id);

        await connection.execute(
            `UPDATE orders
             SET cancel_request_status = ?,
                 cancel_request_decision_note = ?,
                 cancel_request_decided_at = NOW(),
                 cancel_request_decided_by = ?,
                 order_status = CASE WHEN ? = 'accepted' THEN 'cancelled' ELSE order_status END
             WHERE id = ?`,
            [decision, decisionNote, req.user.id, decision, order.id]
        );

        await connection.commit();

        if (decision === 'accepted') void createForUser({ userId: order.user_id, type: 'order_cancelled', title: 'Đơn handmade đã được hủy',
            message: 'Shop đã xử lý và chấp nhận yêu cầu hủy đơn.', targetUrl: `/orders/${order.id}`,
            dedupeKey: `order:${order.id}:cancelled` });
        else void createForUser({ userId: order.user_id, type: 'order_cancel_request_updated', title: 'Yêu cầu hủy đã được xử lý',
            message: 'Shop đã xem xét yêu cầu hủy đơn của bạn.', targetUrl: `/orders/${order.id}`,
            dedupeKey: `order:${order.id}:cancel-request-rejected` });

        const updatedOrder = await getOrderDetailById(order.id);
        return res.json({
            success: true,
            message: decision === "accepted" ? "Đã chấp nhận hủy đơn Handmade" : "Đã từ chối yêu cầu hủy đơn",
            data: updatedOrder
        });
    } catch (error) {
        await connection.rollback();
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error("Resolve cancel request error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi xử lý yêu cầu hủy"
        });
    } finally {
        connection.release();
    }
};

const getAdminOrders = async (req, res) => {
    try {
        const { status, keyword } = req.query;
        const conditions = [];
        const params = [];

        if (status && allowedOrderStatuses.includes(status)) {
            conditions.push("o.order_status = ?");
            params.push(status);
        }

        if (keyword) {
            conditions.push("o.order_code LIKE ?");
            params.push(`%${keyword}%`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

        const [orders] = await db.execute(
            `SELECT
                o.id, o.custom_request_id, o.order_code, o.total_amount, o.payment_method,
                o.payment_status, o.order_status, o.cancel_request_status, o.created_at,
                u.full_name AS customer_name,
                u.email AS customer_email,
                cr.request_code AS custom_request_code
             FROM orders o
             JOIN users u ON u.id = o.user_id
             LEFT JOIN custom_requests cr ON cr.id = o.custom_request_id
             ${whereClause}
             ORDER BY o.created_at DESC`,
            params
        );

        return res.json({
            success: true,
            data: orders.map((order) => ({
                ...order,
                order_status_label: getOrderStatusLabel(order)
            }))
        });
    } catch (error) {
        console.error("Get admin orders error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy danh sách đơn hàng"
        });
    }
};

const getAdminOrderDetail = async (req, res) => {
    try {
        const order = await getOrderDetailById(req.params.id);

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy đơn hàng"
            });
        }

        order.sepay_events = { available: true, events: [] };
        if (order.payment_method === 'bank_transfer') {
            order.sepay_events = await listSePayEventsForOrder(db, { orderId: order.id, orderCode: order.order_code });
            const reportedPaymentWasSettledBySePay = order.transfer_report?.report?.status === 'reported'
                && order.sepay_events.events.some((event) => event.processing_status === 'matched');
            if (reportedPaymentWasSettledBySePay) {
                order.transfer_report = {
                    ...order.transfer_report,
                    report: { ...order.transfer_report.report, reconciliation_source: 'sepay' },
                };
            }
        }

        return res.json({
            success: true,
            data: order
        });
    } catch (error) {
        console.error("Get admin order detail error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy chi tiết đơn hàng"
        });
    }
};

const getAdminSePayEvents = async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, message: 'Chỉ admin được xem giao dịch SePay.' });
    try {
        const [orders] = await db.execute('SELECT id, order_code, custom_request_id, payment_method FROM orders WHERE id = ? LIMIT 1', [req.params.id]);
        if (!orders.length) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        if (orders[0].payment_method !== 'bank_transfer') {
            return res.json({ success: true, data: { available: true, events: [] } });
        }
        const data = await listSePayEventsForOrder(db, { orderId: orders[0].id, orderCode: orders[0].order_code });
        return res.json({ success: true, data });
    } catch (error) {
        console.error('Get Admin SePay events error:', /^[A-Z0-9_]{1,64}$/.test(error?.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(500).json({ success: false, message: 'Không thể tải lịch sử giao dịch SePay.' });
    }
};

const getPendingOrdinaryTransferReports = async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, message: 'Chỉ admin được xem báo chuyển khoản.' });
    try {
        const data = await listPendingTransferReports(db);
        return res.json({ success: true, data });
    } catch (error) {
        if (!error.status) console.error('Ordinary transfer report list failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể tải danh sách báo chuyển khoản.' });
    }
};

const markOrdinaryTransferNotReceived = async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, message: 'Chỉ admin được xử lý báo chuyển khoản.' });
    try {
        const result = await markReportNotReceived(db, { reportId: req.params.reportId, adminId: req.user.id });
        return res.json({ success: true, data: result, message: 'Đã ghi nhận chưa nhận được tiền; đơn vẫn chưa thanh toán.' });
    } catch (error) {
        if (!error.status) console.error('Ordinary transfer report review failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể xử lý báo chuyển khoản.' });
    }
};

const updateOrderStatus = async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, message: 'Chỉ admin được cập nhật trạng thái đơn.' });
    const { order_status } = req.body;
    if (!allowedOrderStatuses.includes(order_status)) return res.status(400).json({ success: false, message: 'Trạng thái đơn hàng không hợp lệ' });
    const connection = await db.getConnection();
    let loyaltyAward = null;
    try {
        await connection.beginTransaction();
        const voucherState = await voucherOrderColumnsState(connection);
        const voucherFeatures = voucherState ? await voucherFeatureState(connection) : { shipping_discount: false };
        const voucherSelect = voucherState
            ? `, discount_amount${voucherFeatures.shipping_discount ? ', shipping_discount_amount' : ', 0.00 AS shipping_discount_amount'}`
            : ', 0.00 AS discount_amount, 0.00 AS shipping_discount_amount';
        const [orders] = await connection.execute(
            `SELECT id, user_id, order_code, custom_request_id, subtotal, shipping_fee, total_amount${voucherSelect}, payment_method, payment_status, order_status, cancel_request_status FROM orders WHERE id = ? LIMIT 1 FOR UPDATE`, [req.params.id]
        );
        if (!orders.length) {
            await connection.rollback();
            return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        }
        const order = orders[0];
        // Reopening a cancelled order could allow a second stock restoration.
        if (order.order_status === 'cancelled') throw cancellationError('Đơn đã hủy không thể cập nhật lại trạng thái qua API này.');
        if (order.custom_request_id) {
            const expectedStatus = handmadeStatusTransitions[order.order_status];
            if (!expectedStatus || order_status !== expectedStatus) {
                throw cancellationError(order.order_status === 'completed'
                    ? 'Đơn handmade đã hoàn thành và không thể cập nhật tiếp.'
                    : 'Trạng thái handmade chỉ được chuyển sang đúng bước kế tiếp. Hãy tải lại đơn để xem trạng thái hiện tại.');
            }
        } else if (order_status !== 'cancelled') {
            const expectedStatus = ordinaryStatusTransitions[order.order_status];
            if (!expectedStatus || order_status !== expectedStatus) {
                throw cancellationError('Trạng thái đơn chỉ được chuyển sang đúng bước kế tiếp. Hãy tải lại đơn để xem trạng thái hiện tại.');
            }
        }
        if (order_status === 'cancelled') {
            if (order.custom_request_id) throw cancellationError('Đơn handmade cần được hủy qua quy trình yêu cầu hủy để bảo toàn đối soát.');
            await requireUnpaidCancellation(connection, order);
            await restoreCancelledOrderStock(connection, order.id);
        }
        const ordinaryTransferNeedsPayment = !order.custom_request_id
            && order.payment_method === 'bank_transfer'
            && ['confirmed', 'processing', 'ready', 'shipping', 'delivered', 'completed'].includes(order_status);
        const ordinaryCompletionNeedsPayment = !order.custom_request_id && order_status === 'completed';
        if (ordinaryTransferNeedsPayment || ordinaryCompletionNeedsPayment) {
            const [payments] = await connection.execute(
                'SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [order.id]
            );
            let fullyPaid = false;
            try {
                const payment = paymentState(order, payments);
                fullyPaid = payment.total > 0n && payment.paid === payment.total;
            } catch { /* Inconsistent historical receipts require reconciliation. */ }
            if (!fullyPaid) {
                throw cancellationError(order.payment_method === 'bank_transfer'
                    ? 'Chỉ chuyển đơn sang khâu lấy hàng sau khi admin xác nhận đủ tiền chuyển khoản.'
                    : 'Chỉ hoàn thành đơn sau khi admin xác nhận đã thu đủ tiền.');
            }
        }
        const handmadeProductionStatuses = ['processing', 'ready', 'shipping', 'delivered'];
        if (order.custom_request_id && handmadeProductionStatuses.includes(order_status)) {
            const [payments] = await connection.execute(
                'SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [order.id]
            );
            let payment;
            try {
                payment = paymentState(order, payments);
            } catch {
                throw cancellationError('Chưa thể bắt đầu sản xuất: dữ liệu thanh toán cần được đối soát với cửa hàng.');
            }
            if (payment.paid < payment.deposit) {
                throw cancellationError('Chỉ có thể bắt đầu sản xuất sau khi cửa hàng xác nhận đủ tiền cọc 50% tiền hàng.');
            }
        }
        if (order.custom_request_id && order_status === 'completed') {
            // Completion requires a consistent set of confirmed receipts; never trust the order flag alone.
            const [receipts] = await connection.execute(
                'SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [order.id]
            );
            let fullyPaid = false;
            try {
                const payment = paymentState(order, receipts);
                fullyPaid = payment.total > 0n && payment.paid === payment.total;
            } catch { /* Invalid historical amounts require reconciliation, not an automatic correction. */ }
            if (!fullyPaid) throw cancellationError('Chưa thể hoàn thành đơn Handmade: cần thu đủ tiền hàng và phí vận chuyển bằng các khoản đã xác nhận; dữ liệu bất thường cần đối soát.');
        }
        if (order_status === 'completed' && order.order_status !== 'completed') {
            loyaltyAward = await loyaltyService.awardForCompletedOrder(connection, order);
        }
        await connection.execute('UPDATE orders SET order_status = ? WHERE id = ?', [order_status, order.id]);
        await connection.commit();
        if (loyaltyAward?.awarded) {
            void createForUser({ userId: order.user_id, type: 'loyalty_points_earned', title: 'Bạn vừa tích lũy điểm',
                message: `Đơn ${order.order_code} vừa hoàn tất. Bạn nhận được ${loyaltyAward.points} điểm thưởng.`,
                targetUrl: '/account?tab=loyalty', dedupeKey: `loyalty-order:${order.id}:earned` });
        }
        const customerStatusEvents = {
            confirmed: ['order_confirmed', 'Đơn hàng đã được xác nhận', 'Shop đang chuẩn bị đơn hàng của bạn.'],
            processing: ['handmade_production_started', 'Shop đã bắt đầu làm sản phẩm', 'Đơn handmade đang được thực hiện.'],
            ready: ['handmade_product_ready', 'Sản phẩm handmade đã hoàn thiện', 'Shop đang chuẩn bị bàn giao đơn hàng.'],
            shipping: ['order_shipping', 'Đơn hàng đang được giao', 'Đơn hàng đã được bàn giao vận chuyển.'],
            delivered: ['order_delivered', 'Đơn hàng đã giao thành công', 'Shop đã cập nhật đơn hàng là đã giao.'],
            completed: ['order_completed', 'Đơn hàng đã hoàn tất', 'Cảm ơn bạn đã mua sắm tại Len Nhà Mình.'],
            cancelled: ['order_cancelled', 'Đơn hàng đã được hủy', 'Trạng thái đơn hàng đã chuyển sang đã hủy.'],
        };
        const [eventType, eventTitle, eventMessage] = customerStatusEvents[order_status] || [];
        if (eventType) void createForUser({ userId: order.user_id, type: eventType, title: eventTitle, message: eventMessage,
            targetUrl: `/orders/${order.id}`, dedupeKey: `order:${order.id}:status:${order_status}` });
        const updatedOrder = await getOrderDetailById(order.id);
        return res.json({ success: true, message: 'Cập nhật trạng thái đơn hàng thành công', data: updatedOrder });
    } catch (error) {
        await connection.rollback();
        if (!error.status) console.error('Update order status error:', error);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Có lỗi hệ thống khi cập nhật trạng thái đơn hàng' });
    } finally { connection.release(); }
};

module.exports = {
    confirmOrdinaryTransferPayment,
    reportOrdinaryTransfer,
    reportHandmadeBalanceTransfer,
    createOrder,
    createBuyNowOrder,
    createOrderFromCustomRequest,
    selectPaymentMethodForMyOrder,
    confirmOrderPayment,
    getMyOrders,
    getMyOrderDetail,
    cancelMyOrder,
    requestCancelMyOrder,
    getAdminOrders,
    getAdminOrderDetail,
    getAdminSePayEvents,
    getPendingOrdinaryTransferReports,
    markOrdinaryTransferNotReceived,
    resolveOrderCancelRequest,
    updateOrderStatus,
    statusLabels
};







