const fail = (status, message) => Object.assign(new Error(message), { status });
const schemaFail = () => fail(503, 'Mã giảm giá chưa sẵn sàng. Cần triển khai migration voucher đã được phê duyệt.');
const cents = (value) => {
    if (typeof value !== 'string' && typeof value !== 'number') throw fail(409, 'Giá trị đơn hàng không hợp lệ.');
    const text = String(value);
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) throw fail(409, 'Giá trị đơn hàng không hợp lệ.');
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};
const decimal = (value) => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
const normalizeVoucherCode = (code) => {
    if (typeof code !== 'string') throw fail(400, 'Vui lòng nhập mã giảm giá.');
    const normalized = code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,50}$/.test(normalized)) throw fail(400, 'Mã giảm giá không hợp lệ.');
    return normalized;
};
const loyaltyEnvironment = () => process.env.NODE_ENV === 'production' ? 'production' : 'demo';

async function requireVoucherSchema(connection) {
    const [tables] = await connection.execute(`SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('vouchers','orders')`);
    const voucherTable = tables.find((table) => table.TABLE_NAME === 'vouchers');
    const orderTable = tables.find((table) => table.TABLE_NAME === 'orders');
    if (!voucherTable || voucherTable.ENGINE !== 'InnoDB' || !orderTable || orderTable.ENGINE !== 'InnoDB') throw schemaFail();

    const [columns] = await connection.execute(`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
        AND ((TABLE_NAME = 'vouchers' AND COLUMN_NAME IN ('id','code','discount_type','discount_value','max_discount_amount','min_order_amount','starts_at','expires_at','usage_limit','is_active','created_at','updated_at'))
        OR (TABLE_NAME = 'orders' AND COLUMN_NAME IN ('voucher_id','voucher_code','discount_amount')))`);
    const get = (table, name) => columns.find((column) => column.TABLE_NAME === table && column.COLUMN_NAME === name);
    const expected = [
        ['vouchers','id','bigint(20)','NO'], ['vouchers','code','varchar(50)','NO'],
        ['vouchers','discount_type',null,'NO'], ['vouchers','discount_value','decimal(12,2)','NO'],
        ['vouchers','max_discount_amount','decimal(12,2)','YES'], ['vouchers','min_order_amount','decimal(12,2)','NO'],
        ['vouchers','starts_at','datetime','NO'], ['vouchers','expires_at','datetime','NO'],
        ['vouchers','usage_limit','int(11)','YES'], ['vouchers','is_active','tinyint(1)','NO'],
        ['vouchers','created_at','timestamp','NO'], ['vouchers','updated_at','timestamp','NO'],
        ['orders','voucher_id','bigint(20)','YES'], ['orders','voucher_code','varchar(50)','YES'],
        ['orders','discount_amount','decimal(12,2)','NO'],
    ];
    if (expected.some(([table, name, type, nullable]) => {
        const column = get(table, name);
        if (!column || column.IS_NULLABLE !== nullable) return true;
        if (type == null) return !["enum('percent','fixed')", "enum('percent','fixed','free_shipping')"].includes(column.COLUMN_TYPE);
        return column.COLUMN_TYPE !== type;
    })) throw schemaFail();

    const [indexes] = await connection.execute(`SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME
        FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
        AND ((TABLE_NAME = 'vouchers' AND INDEX_NAME = 'uq_vouchers_code') OR (TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_voucher_usage'))`);
    const [foreignKeys] = await connection.execute(`SELECT COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
        FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
        AND CONSTRAINT_NAME = 'fk_orders_voucher'`);
    if (!indexes.some((item) => item.TABLE_NAME === 'vouchers' && item.INDEX_NAME === 'uq_vouchers_code' && Number(item.NON_UNIQUE) === 0 && item.COLUMN_NAME === 'code')
        || !indexes.some((item) => item.TABLE_NAME === 'orders' && item.INDEX_NAME === 'idx_orders_voucher_usage' && item.COLUMN_NAME === 'voucher_id')
        || !foreignKeys.some((item) => item.COLUMN_NAME === 'voucher_id' && item.REFERENCED_TABLE_NAME === 'vouchers' && item.REFERENCED_COLUMN_NAME === 'id')) throw schemaFail();
}

async function voucherVisibilityColumnState(connection) {
    const [rows] = await connection.execute(`SELECT COLUMN_TYPE, IS_NULLABLE
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vouchers' AND COLUMN_NAME = 'is_public'`);
    if (!rows.length) return false;
    if (rows[0].COLUMN_TYPE !== 'tinyint(1)' || rows[0].IS_NULLABLE !== 'NO') throw schemaFail();
    return true;
}

async function requirePublicVoucherSchema(connection) {
    await requireVoucherSchema(connection);
    if (!await voucherVisibilityColumnState(connection)) {
        throw fail(503, 'Danh sách ưu đãi công khai chưa sẵn sàng. Cần triển khai migration phân loại voucher công khai.');
    }
}

async function voucherOrderColumnsState(connection) {
    const [rows] = await connection.execute(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
        AND COLUMN_NAME IN ('voucher_id','voucher_code','discount_amount')`);
    const count = new Set(rows.map((row) => row.COLUMN_NAME)).size;
    if (count === 0) return false;
    if (count !== 3) throw schemaFail();
    return true;
}

async function voucherFeatureState(connection) {
    const [columns] = await connection.execute(`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
        AND ((TABLE_NAME = 'vouchers' AND COLUMN_NAME = 'customer_usage_limit')
        OR (TABLE_NAME = 'orders' AND COLUMN_NAME = 'shipping_discount_amount'))`);
    const customerLimit = columns.find(row => row.TABLE_NAME === 'vouchers' && row.COLUMN_NAME === 'customer_usage_limit');
    const shippingDiscount = columns.find(row => row.TABLE_NAME === 'orders' && row.COLUMN_NAME === 'shipping_discount_amount');
    const [typeRows] = await connection.execute(`SELECT COLUMN_TYPE FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vouchers' AND COLUMN_NAME = 'discount_type'`);
    const extendedType = typeRows[0]?.COLUMN_TYPE === "enum('percent','fixed','free_shipping')";
    return {
        customer_usage_limit: customerLimit?.COLUMN_TYPE === 'int(11)' && customerLimit.IS_NULLABLE === 'YES',
        shipping_discount: Boolean(shippingDiscount?.COLUMN_TYPE === 'decimal(12,2)' && shippingDiscount.IS_NULLABLE === 'NO' && extendedType),
    };
}

async function voucherLoyaltyColumnsState(connection) {
    const [rows] = await connection.execute('SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=\'vouchers\' AND COLUMN_NAME IN (\'owner_user_id\',\'issued_source\',\'issued_environment\')');
    const count = new Set(rows.map(row => row.COLUMN_NAME)).size;
    if (count === 0) return false;
    if (count !== 3) throw schemaFail();
    return true;
}

function requireLoyaltyVoucherOwner(voucher, userId, environment, columnsReady) {
    if (!columnsReady) return;
    if (voucher.issued_source === 'loyalty'
        && (String(voucher.owner_user_id) !== String(userId)
            || voucher.issued_environment !== environment
            || environment !== loyaltyEnvironment())) {
        throw fail(400, 'Mã ưu đãi này không thuộc tài khoản hoặc môi trường hiện tại.');
    }
}

function computeDiscountCents(voucher, subtotalCents) {
    let discount = voucher.discount_type === 'percent'
        ? (subtotalCents * cents(voucher.discount_value) + 5000n) / 10000n
        : cents(voucher.discount_value);
    if (voucher.max_discount_amount != null) discount = discount < cents(voucher.max_discount_amount) ? discount : cents(voucher.max_discount_amount);
    return discount < subtotalCents ? discount : subtotalCents;
}

function computeVoucherDiscountsCents(voucher, subtotalCents, shippingFeeCents = 0n) {
    if (voucher.discount_type === 'free_shipping') {
        const cap = voucher.max_discount_amount == null ? shippingFeeCents : cents(voucher.max_discount_amount);
        const shippingDiscountCents = cap < shippingFeeCents ? cap : shippingFeeCents;
        return { discountCents: 0n, shippingDiscountCents };
    }
    return { discountCents: computeDiscountCents(voucher, subtotalCents), shippingDiscountCents: 0n };
}

async function lockVoucherForOrder(connection, code, subtotalCents, { userId, shippingFeeCents = 0n, environment = loyaltyEnvironment() } = {}) {
    if (!code) return { id: null, code: null, discountCents: 0n, shippingDiscountCents: 0n };
    await requireVoucherSchema(connection);
    const normalized = normalizeVoucherCode(code);
    const [rows] = await connection.execute(`SELECT *, (starts_at <= NOW() AND expires_at > NOW()) AS within_period
        FROM vouchers WHERE code = ? LIMIT 1 FOR UPDATE`, [normalized]);
    const voucher = rows[0];
    if (!voucher || !Number(voucher.is_active) || !Number(voucher.within_period)) throw fail(400, 'Mã giảm giá không tồn tại, chưa đến hạn hoặc đã hết hạn.');
    requireLoyaltyVoucherOwner(voucher, userId, environment, await voucherLoyaltyColumnsState(connection));
    if (subtotalCents < cents(voucher.min_order_amount)) throw fail(400, 'Đơn hàng chưa đạt giá trị tối thiểu để sử dụng mã này.');
    const features = await voucherFeatureState(connection);
    if (voucher.discount_type === 'free_shipping' && !features.shipping_discount) {
        throw fail(503, 'Mã giảm phí vận chuyển chưa sẵn sàng. Cần triển khai migration voucher đã được phê duyệt.');
    }
    if (voucher.customer_usage_limit != null && !features.customer_usage_limit) {
        throw schemaFail();
    }
    if (voucher.usage_limit != null) {
        const [usage] = await connection.execute(`SELECT COUNT(*) AS used_count FROM orders o
            WHERE o.voucher_id = ? AND o.custom_request_id IS NULL
            AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'paid'))`, [voucher.id]);
        if (Number(usage[0]?.used_count || 0) >= Number(voucher.usage_limit)) throw fail(409, 'Mã giảm giá đã hết lượt sử dụng.');
    }
    if (voucher.customer_usage_limit != null) {
        if (!Number.isSafeInteger(Number(userId)) || Number(userId) < 1) throw fail(401, 'Vui lòng đăng nhập để sử dụng mã giảm giá này.');
        const [usage] = await connection.execute(`SELECT COUNT(*) AS used_count FROM orders o
            WHERE o.voucher_id = ? AND o.user_id = ? AND o.custom_request_id IS NULL
            AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'paid'))`, [voucher.id, userId]);
        if (Number(usage[0]?.used_count || 0) >= Number(voucher.customer_usage_limit)) throw fail(409, 'Bạn đã sử dụng hết lượt cho mã giảm giá này.');
    }
    const { discountCents, shippingDiscountCents } = computeVoucherDiscountsCents(voucher, subtotalCents, shippingFeeCents);
    if (discountCents <= 0n && shippingDiscountCents <= 0n) throw fail(400, 'Mã giảm giá không áp dụng được cho đơn hàng này.');
    return { id: Number(voucher.id), code: normalized, discountCents, shippingDiscountCents };
}

async function quoteVoucher(connection, { code, subtotal, shippingFee = '0.00', userId, environment = loyaltyEnvironment() }) {
    await requireVoucherSchema(connection);
    const normalized = normalizeVoucherCode(code);
    const subtotalCents = cents(subtotal);
    const shippingFeeCents = cents(shippingFee);
    const [rows] = await connection.execute(`SELECT *, (starts_at <= NOW() AND expires_at > NOW()) AS within_period
        FROM vouchers WHERE code = ? LIMIT 1`, [normalized]);
    const voucher = rows[0];
    if (!voucher || !Number(voucher.is_active) || !Number(voucher.within_period)) throw fail(400, 'Mã giảm giá không tồn tại, chưa đến hạn hoặc đã hết hạn.');
    requireLoyaltyVoucherOwner(voucher, userId, environment, await voucherLoyaltyColumnsState(connection));
    if (subtotalCents < cents(voucher.min_order_amount)) throw fail(400, 'Đơn hàng chưa đạt giá trị tối thiểu để sử dụng mã này.');
    if (voucher.usage_limit != null) {
        const [usage] = await connection.execute(`SELECT COUNT(*) AS used_count FROM orders o
            WHERE o.voucher_id = ? AND o.custom_request_id IS NULL
            AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'paid'))`, [voucher.id]);
        if (Number(usage[0]?.used_count || 0) >= Number(voucher.usage_limit)) throw fail(409, 'Mã giảm giá đã hết lượt sử dụng.');
    }
    const features = await voucherFeatureState(connection);
    if (voucher.discount_type === 'free_shipping' && !features.shipping_discount) {
        throw fail(503, 'Mã giảm phí vận chuyển chưa sẵn sàng. Cần triển khai migration voucher đã được phê duyệt.');
    }
    if (voucher.customer_usage_limit != null) {
        if (!features.customer_usage_limit) throw schemaFail();
        const [usage] = await connection.execute(`SELECT COUNT(*) AS used_count FROM orders o
            WHERE o.voucher_id = ? AND o.user_id = ? AND o.custom_request_id IS NULL
            AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'paid'))`, [voucher.id, userId]);
        if (Number(usage[0]?.used_count || 0) >= Number(voucher.customer_usage_limit)) throw fail(409, 'Bạn đã sử dụng hết lượt cho mã giảm giá này.');
    }
    const { discountCents, shippingDiscountCents } = computeVoucherDiscountsCents(voucher, subtotalCents, shippingFeeCents);
    if (discountCents <= 0n && shippingDiscountCents <= 0n) throw fail(400, 'Mã giảm giá không áp dụng được cho đơn hàng này.');
    return { code: normalized, discount_amount: decimal(discountCents), shipping_discount_amount: decimal(shippingDiscountCents),
        shipping_fee: decimal(shippingFeeCents), total_amount: decimal(subtotalCents - discountCents + shippingFeeCents - shippingDiscountCents),
        discount_type: voucher.discount_type, discount_value: voucher.discount_value, max_discount_amount: voucher.max_discount_amount };
}

module.exports = { cents, decimal, normalizeVoucherCode, requireVoucherSchema, voucherVisibilityColumnState, requirePublicVoucherSchema,
    voucherOrderColumnsState, voucherFeatureState, voucherLoyaltyColumnsState, requireLoyaltyVoucherOwner,
    computeDiscountCents, computeVoucherDiscountsCents, lockVoucherForOrder, quoteVoucher, fail };
