const db = require('../config/database');
const { cents, decimal, normalizeVoucherCode, requireVoucherSchema, voucherVisibilityColumnState, requirePublicVoucherSchema, voucherFeatureState, voucherLoyaltyColumnsState, quoteVoucher, fail } = require('../services/voucherService');

const cleanMoney = (value, field, allowZero = true) => {
    try {
        const amount = cents(value);
        if ((!allowZero && amount <= 0n) || (allowZero && amount < 0n)) throw new Error('range');
        return decimal(amount);
    } catch { throw fail(400, `${field} không hợp lệ.`); }
};

function normalizePayload(body = {}) {
    const code = normalizeVoucherCode(body.code);
    const discountType = body.discount_type;
    if (!['percent', 'fixed', 'free_shipping'].includes(discountType)) throw fail(400, 'Loại giảm giá không hợp lệ.');
    const value = cleanMoney(body.discount_value ?? (discountType === 'free_shipping' ? '0' : ''), 'Mức giảm', discountType === 'free_shipping');
    const valueCents = cents(value);
    if (discountType === 'percent' && valueCents > 10000n) throw fail(400, 'Mức giảm theo phần trăm không được vượt quá 100%.');
    if (discountType === 'free_shipping' && valueCents !== 0n) throw fail(400, 'Mã giảm phí vận chuyển không cần nhập giá trị giảm.');
    const maxDiscountAmount = body.max_discount_amount === '' || body.max_discount_amount == null
        ? null : cleanMoney(body.max_discount_amount, 'Mức giảm tối đa', false);
    const minOrderAmount = cleanMoney(body.min_order_amount ?? '0', 'Giá trị đơn tối thiểu');
    const startsAt = typeof body.starts_at === 'string' ? body.starts_at.trim().replace('T', ' ') : '';
    const expiresAt = typeof body.expires_at === 'string' ? body.expires_at.trim().replace('T', ' ') : '';
    const datePattern = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/;
    if (!datePattern.test(startsAt) || !datePattern.test(expiresAt) || new Date(expiresAt).getTime() <= new Date(startsAt).getTime()) {
        throw fail(400, 'Thời gian bắt đầu và kết thúc không hợp lệ.');
    }
    const usageLimit = body.usage_limit === '' || body.usage_limit == null ? null : Number(body.usage_limit);
    if (usageLimit != null && (!Number.isSafeInteger(usageLimit) || usageLimit < 1 || usageLimit > 2147483647)) throw fail(400, 'Giới hạn lượt dùng phải là số nguyên dương.');
    const customerUsageLimit = body.customer_usage_limit === '' || body.customer_usage_limit == null ? null : Number(body.customer_usage_limit);
    if (customerUsageLimit != null && (!Number.isSafeInteger(customerUsageLimit) || customerUsageLimit < 1 || customerUsageLimit > 2147483647)) throw fail(400, 'Giới hạn lượt dùng mỗi khách phải là số nguyên dương.');
    const isActive = body.is_active === true || body.is_active === 1 || body.is_active === '1' ? 1
        : body.is_active === false || body.is_active === 0 || body.is_active === '0' ? 0 : null;
    if (isActive == null) throw fail(400, 'Trạng thái voucher không hợp lệ.');
    const isPublic = body.is_public === true || body.is_public === 1 || body.is_public === '1' ? 1
        : body.is_public === false || body.is_public === 0 || body.is_public === '0' || body.is_public == null ? 0 : null;
    if (isPublic == null) throw fail(400, 'Phạm vi hiển thị voucher không hợp lệ.');
    return { code, discountType, value, maxDiscountAmount, minOrderAmount, startsAt, expiresAt, usageLimit, customerUsageLimit, isActive, isPublic };
}

const adminList = async (req, res) => {
    try {
        await requireVoucherSchema(db);
        const hasPublicFlag = await voucherVisibilityColumnState(db);
        const features = await voucherFeatureState(db);
        const hasLoyaltyOrigin = await voucherLoyaltyColumnsState(db);
        const [rows] = await db.execute(`SELECT v.id,v.code,v.discount_type,v.discount_value,v.max_discount_amount,
            v.min_order_amount,v.starts_at,v.expires_at,v.usage_limit,${features.customer_usage_limit ? 'v.customer_usage_limit' : 'NULL AS customer_usage_limit'},v.is_active,v.created_at,v.updated_at,
            ${hasPublicFlag ? 'v.is_public' : '0 AS is_public'},
            ${hasLoyaltyOrigin ? 'v.owner_user_id,v.issued_source,v.issued_environment' : "NULL AS owner_user_id,'admin' AS issued_source,NULL AS issued_environment"},
            (SELECT COUNT(*) FROM orders o WHERE o.voucher_id=v.id AND o.custom_request_id IS NULL
                AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                    OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status='paid'))) AS used_count
            FROM vouchers v ORDER BY v.created_at DESC, v.id DESC`);
        return res.json({ success: true, data: rows, capabilities: { public_visibility: hasPublicFlag, loyalty_origin: hasLoyaltyOrigin,
            customer_usage_limit: features.customer_usage_limit, shipping_discount: features.shipping_discount } });
    } catch (error) {
        if (!error.status) console.error('Voucher list error:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể tải danh sách mã giảm giá.' });
    }
};

const publicList = async (req, res) => {
    try {
        await requirePublicVoucherSchema(db);
        let subtotal = null;
        if (req.query.subtotal != null && req.query.subtotal !== '') {
            subtotal = cents(req.query.subtotal);
        }
        const requestedLimit = Number(req.query.limit || 50);
        const limit = Number.isSafeInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 50;
        const hasLoyaltyOrigin = await voucherLoyaltyColumnsState(db);
        const [rows] = await db.execute(`SELECT v.code,v.discount_type,v.discount_value,v.max_discount_amount,
                v.min_order_amount,v.starts_at,v.expires_at,
                (v.usage_limit IS NULL OR (SELECT COUNT(*) FROM orders o WHERE o.voucher_id=v.id
                    AND o.custom_request_id IS NULL
                    AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                        OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status='paid'))) < v.usage_limit) AS has_uses
            FROM vouchers v
            WHERE v.is_public=1 AND v.is_active=1 AND v.starts_at<=NOW() AND v.expires_at>NOW()
              ${hasLoyaltyOrigin ? "AND v.issued_source='admin'" : ''}
            HAVING has_uses=1
            ORDER BY v.expires_at ASC,v.id DESC LIMIT ?`, [limit]);
        const data = rows.map(({ has_uses, ...voucher }) => {
            const eligible = subtotal == null || subtotal >= cents(voucher.min_order_amount);
            return {
                ...voucher,
                eligible,
                reason: eligible ? null : `Đơn hàng tối thiểu ${formatVoucherAmount(voucher.min_order_amount)} để dùng mã này.`,
            };
        });
        return res.json({ success: true, data });
    } catch (error) {
        if (!error.status) console.error('Public voucher list error:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể tải ưu đãi lúc này.' });
    }
};

function formatVoucherAmount(value) {
    return `${Number(value || 0).toLocaleString('vi-VN')}đ`;
}

const adminCreate = async (req, res) => {
    let connection;
    try {
        const data = normalizePayload(req.body);
        connection = await db.getConnection();
        await requireVoucherSchema(connection);
        const hasPublicFlag = await voucherVisibilityColumnState(connection);
        const features = await voucherFeatureState(connection);
        const hasLoyaltyOrigin = await voucherLoyaltyColumnsState(connection);
        if ((data.discountType === 'free_shipping' && !features.shipping_discount)
            || (data.customerUsageLimit != null && !features.customer_usage_limit)) throw fail(503, 'Tùy chọn voucher này cần migration voucher đã được phê duyệt.');
        if (data.isPublic && !hasPublicFlag) throw fail(503, 'Chưa thể công khai voucher trước khi cập nhật schema hiển thị ưu đãi.');
        const columns = ['code','discount_type','discount_value','max_discount_amount','min_order_amount','starts_at','expires_at','usage_limit','is_active'];
        const values = [data.code,data.discountType,data.value,data.maxDiscountAmount,data.minOrderAmount,data.startsAt,data.expiresAt,data.usageLimit,data.isActive];
        if (features.customer_usage_limit) { columns.push('customer_usage_limit'); values.push(data.customerUsageLimit); }
        if (hasPublicFlag) { columns.push('is_public'); values.push(data.isPublic); }
        const [result] = await connection.execute(`INSERT INTO vouchers (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`, values);
        const [rows] = await connection.execute('SELECT * FROM vouchers WHERE id=? LIMIT 1', [result.insertId]);
        return res.status(201).json({ success: true, data: rows[0], message: 'Đã tạo mã giảm giá.' });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ success: false, message: 'Mã giảm giá đã tồn tại.' });
        if (!error.status) console.error('Voucher create error:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể tạo mã giảm giá.' });
    } finally { connection?.release(); }
};

const adminUpdate = async (req, res) => {
    let connection;
    try {
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id < 1) throw fail(400, 'Mã voucher không hợp lệ.');
        const data = normalizePayload(req.body);
        connection = await db.getConnection();
        await requireVoucherSchema(connection);
        const hasPublicFlag = await voucherVisibilityColumnState(connection);
        const features = await voucherFeatureState(connection);
        const hasLoyaltyOrigin = await voucherLoyaltyColumnsState(connection);
        if ((data.discountType === 'free_shipping' && !features.shipping_discount)
            || (data.customerUsageLimit != null && !features.customer_usage_limit)) throw fail(503, 'Tùy chọn voucher này cần migration voucher đã được phê duyệt.');
        if (data.isPublic && !hasPublicFlag) throw fail(503, 'Chưa thể công khai voucher trước khi cập nhật schema hiển thị ưu đãi.');
        await connection.beginTransaction();
        const [current] = await connection.execute(`SELECT id,${hasLoyaltyOrigin ? 'issued_source' : "'admin' AS issued_source"} FROM vouchers WHERE id=? LIMIT 1 FOR UPDATE`, [id]);
        if (!current.length) throw fail(404, 'Không tìm thấy mã giảm giá.');
        if (current[0].issued_source === 'loyalty') throw fail(409, 'Voucher đổi từ điểm thưởng không thể chỉnh sửa.');
        const assignments = ['code=?','discount_type=?','discount_value=?','max_discount_amount=?','min_order_amount=?','starts_at=?','expires_at=?','usage_limit=?','is_active=?'];
        const values = [data.code,data.discountType,data.value,data.maxDiscountAmount,data.minOrderAmount,data.startsAt,data.expiresAt,data.usageLimit,data.isActive];
        if (features.customer_usage_limit) { assignments.push('customer_usage_limit=?'); values.push(data.customerUsageLimit); }
        if (hasPublicFlag) { assignments.push('is_public=?'); values.push(data.isPublic); }
        values.push(id);
        await connection.execute(`UPDATE vouchers SET ${assignments.join(',')} WHERE id=?`, values);
        await connection.commit();
        const [rows] = await connection.execute('SELECT * FROM vouchers WHERE id=? LIMIT 1', [id]);
        return res.json({ success: true, data: rows[0], message: 'Đã cập nhật mã giảm giá.' });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => {});
        if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ success: false, message: 'Mã giảm giá đã tồn tại.' });
        if (!error.status) console.error('Voucher update error:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể cập nhật mã giảm giá.' });
    } finally { connection?.release(); }
};

const adminSetStatus = async (req, res) => {
    let connection;
    try {
        const id = Number(req.params.id);
        const active = req.body?.is_active === true || req.body?.is_active === 1 || req.body?.is_active === '1' ? 1
            : req.body?.is_active === false || req.body?.is_active === 0 || req.body?.is_active === '0' ? 0 : null;
        if (!Number.isSafeInteger(id) || id < 1 || active == null) throw fail(400, 'Thông tin trạng thái không hợp lệ.');
        connection = await db.getConnection();
        await requireVoucherSchema(connection);
        const hasLoyaltyOrigin = await voucherLoyaltyColumnsState(connection);
        const [result] = await connection.execute(`UPDATE vouchers SET is_active=? WHERE id=?${hasLoyaltyOrigin ? " AND issued_source='admin'" : ''}`, [active,id]);
        if (!result.affectedRows) {
            if (hasLoyaltyOrigin) {
                const [current] = await connection.execute('SELECT issued_source FROM vouchers WHERE id=? LIMIT 1', [id]);
                if (current[0]?.issued_source === 'loyalty') throw fail(409, 'Voucher đổi từ điểm thưởng không thể chỉnh sửa.');
            }
            return res.status(404).json({ success: false, message: 'Không tìm thấy mã giảm giá.' });
        }
        return res.json({ success: true, message: active ? 'Đã bật mã giảm giá.' : 'Đã tắt mã giảm giá.' });
    } catch (error) {
        if (!error.status) console.error('Voucher status error:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể thay đổi trạng thái mã giảm giá.' });
    } finally { connection?.release(); }
};

const validateForCheckout = async (req, res) => {
    let connection;
    try {
        const { code, cart_item_ids: rawIds, product_id: rawProductId, quantity: rawQuantity } = req.body || {};
        connection = await db.getConnection();
        await requireVoucherSchema(connection);
        let items = [];
        if (rawProductId != null) {
            const productId = Number(rawProductId), quantity = Number(rawQuantity);
            if (!Number.isSafeInteger(productId) || productId < 1 || !Number.isSafeInteger(quantity) || quantity < 1) throw fail(400, 'Sản phẩm hoặc số lượng không hợp lệ.');
            const [rows] = await connection.execute(`SELECT id,price,stock_quantity,status FROM products WHERE id=? LIMIT 1`, [productId]);
            if (!rows.length || rows[0].status !== 'active' || Number(rows[0].stock_quantity) < quantity) throw fail(400, 'Sản phẩm đã ngừng bán hoặc không đủ tồn kho.');
            items = [{ price: rows[0].price, quantity }];
        } else {
            if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 100) throw fail(400, 'Vui lòng chọn sản phẩm cần thanh toán.');
            const ids = [...new Set(rawIds.map(Number))];
            if (ids.length !== rawIds.length || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) throw fail(400, 'Danh sách sản phẩm không hợp lệ.');
            const [carts] = await connection.execute('SELECT id FROM carts WHERE user_id=? LIMIT 1', [req.user.id]);
            if (!carts.length) throw fail(400, 'Giỏ hàng đang trống.');
            const placeholders = ids.map(() => '?').join(',');
            const [rows] = await connection.execute(`SELECT p.price,ci.quantity,p.stock_quantity,p.status
                FROM cart_items ci JOIN products p ON p.id=ci.product_id
                WHERE ci.cart_id=? AND ci.id IN (${placeholders})`, [carts[0].id,...ids]);
            if (rows.length !== ids.length || rows.some((row) => row.status !== 'active' || Number(row.quantity) < 1 || Number(row.quantity) > Number(row.stock_quantity))) throw fail(409, 'Sản phẩm đã thay đổi. Hãy tải lại giỏ hàng.');
            items = rows;
        }
        let subtotalCents = 0n;
        for (const item of items) subtotalCents += cents(item.price) * BigInt(item.quantity);
        const shippingFee = '30000.00';
        const quote = await quoteVoucher(connection, { code, subtotal: decimal(subtotalCents), shippingFee, userId: req.user.id });
        return res.json({ success: true, data: { ...quote, subtotal: decimal(subtotalCents) } });
    } catch (error) {
        if (!error.status) console.error('Voucher validation error:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể kiểm tra mã giảm giá.' });
    } finally { connection?.release(); }
};

const adminUsageHistory = async (req, res) => {
    try {
        await requireVoucherSchema(db);
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id < 1) throw fail(400, 'Mã voucher không hợp lệ.');
        const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
        const [rows] = await db.execute(`SELECT o.id AS order_id,o.order_code,o.user_id,u.full_name AS customer_name,
                o.created_at,o.order_status,o.payment_status,o.subtotal,o.discount_amount,
                o.shipping_fee,o.total_amount
            FROM orders o JOIN users u ON u.id=o.user_id
            WHERE o.voucher_id=? AND o.custom_request_id IS NULL
            ORDER BY o.created_at DESC,o.id DESC LIMIT ?`, [id, limit]);
        return res.json({ success: true, data: rows });
    } catch (error) {
        if (!error.status) console.error('Voucher history error:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể tải lịch sử sử dụng mã.' });
    }
};

module.exports = { publicList, adminList, adminUsageHistory, adminCreate, adminUpdate, adminSetStatus, validateForCheckout };
