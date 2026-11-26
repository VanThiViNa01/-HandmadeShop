const test = require('node:test');
const assert = require('node:assert/strict');
const { computeDiscountCents, computeVoucherDiscountsCents, voucherFeatureState, lockVoucherForOrder } = require('../src/services/voucherService');

test('percent and fixed discounts are capped and never exceed merchandise subtotal', () => {
    assert.equal(computeDiscountCents({ discount_type: 'percent', discount_value: '15.00', max_discount_amount: '10.00' }, 100000n), 1000n);
    assert.equal(computeDiscountCents({ discount_type: 'fixed', discount_value: '900.00', max_discount_amount: null }, 10000n), 10000n);
});

test('free shipping is capped by both configured maximum and shipping fee', () => {
    assert.deepEqual(computeVoucherDiscountsCents({ discount_type: 'free_shipping', max_discount_amount: null }, 10000n, 3000n),
        { discountCents: 0n, shippingDiscountCents: 3000n });
    assert.deepEqual(computeVoucherDiscountsCents({ discount_type: 'free_shipping', max_discount_amount: '12.50' }, 10000n, 3000n),
        { discountCents: 0n, shippingDiscountCents: 1250n });
});

function voucherConnection({ customerUsed = 0, voucher = {} } = {}) {
    const fields = [
        ['vouchers','id','bigint(20)','NO'], ['vouchers','code','varchar(50)','NO'],
        ['vouchers','discount_type',"enum('percent','fixed','free_shipping')",'NO'], ['vouchers','discount_value','decimal(12,2)','NO'],
        ['vouchers','max_discount_amount','decimal(12,2)','YES'], ['vouchers','min_order_amount','decimal(12,2)','NO'],
        ['vouchers','starts_at','datetime','NO'], ['vouchers','expires_at','datetime','NO'], ['vouchers','usage_limit','int(11)','YES'],
        ['vouchers','is_active','tinyint(1)','NO'], ['vouchers','created_at','timestamp','NO'], ['vouchers','updated_at','timestamp','NO'],
        ['vouchers','customer_usage_limit','int(11)','YES'], ['orders','voucher_id','bigint(20)','YES'],
        ['orders','voucher_code','varchar(50)','YES'], ['orders','discount_amount','decimal(12,2)','NO'],
        ['orders','shipping_discount_amount','decimal(12,2)','NO'],
    ].map(([TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE]) => ({ TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE }));
    const calls = [];
    return {
        calls,
        async execute(sql, params = []) {
            calls.push({ sql, params });
            if (sql.includes('information_schema.TABLES')) return [[{ TABLE_NAME:'vouchers',ENGINE:'InnoDB' },{ TABLE_NAME:'orders',ENGINE:'InnoDB' }]];
            if (sql.includes('information_schema.COLUMNS') && sql.includes("COLUMN_NAME IN ('id','code'")) return [fields];
            if (sql.includes("COLUMN_NAME IN ('owner_user_id','issued_source','issued_environment')")) return [[]];
            if (sql.includes('information_schema.COLUMNS') && sql.includes("COLUMN_NAME = 'customer_usage_limit'")) return [fields.filter((row) => row.COLUMN_NAME === 'customer_usage_limit' || row.COLUMN_NAME === 'shipping_discount_amount')];
            if (sql.includes("COLUMN_NAME = 'discount_type'")) return [[{ COLUMN_TYPE:"enum('percent','fixed','free_shipping')" }]];
            if (sql.includes('information_schema.STATISTICS')) return [[
                { TABLE_NAME:'vouchers',INDEX_NAME:'uq_vouchers_code',NON_UNIQUE:0,COLUMN_NAME:'code' },
                { TABLE_NAME:'orders',INDEX_NAME:'idx_orders_voucher_usage',NON_UNIQUE:1,COLUMN_NAME:'voucher_id' },
            ]];
            if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return [[{ COLUMN_NAME:'voucher_id',REFERENCED_TABLE_NAME:'vouchers',REFERENCED_COLUMN_NAME:'id' }]];
            if (sql.includes('FROM vouchers WHERE code = ?')) return [[{ id:9,code:'SAVE',discount_type:'percent',discount_value:'10.00',max_discount_amount:null,min_order_amount:'0.00',usage_limit:10,customer_usage_limit:1,is_active:1,within_period:1,...voucher }]];
            if (sql.includes('SELECT COUNT(*) AS used_count')) {
                return [[{ used_count: sql.includes('o.user_id = ?') ? customerUsed : 0 }]];
            }
            throw new Error(`Unexpected query in voucher mock: ${sql}`);
        },
    };
}

test('feature detection only enables shipping and customer caps when their exact schema is present', async () => {
    const connection = voucherConnection();
    assert.deepEqual(await voucherFeatureState(connection), { customer_usage_limit:true, shipping_discount:true });
});

test('order-time customer cap is checked against the authenticated user under voucher row lock', async () => {
    const connection = voucherConnection({ customerUsed:0 });
    const applied = await lockVoucherForOrder(connection, 'save', 10000n, { userId:44, shippingFeeCents:3000n });
    assert.equal(applied.discountCents, 1000n);
    assert.ok(connection.calls.some(({ sql }) => sql.includes('FOR UPDATE') && sql.includes('FROM vouchers WHERE code')));
    assert.ok(connection.calls.some(({ sql, params }) => sql.includes('o.user_id = ?') && params[1] === 44));

    const usedConnection = voucherConnection({ customerUsed:1 });
    await assert.rejects(lockVoucherForOrder(usedConnection, 'save', 10000n, { userId:44, shippingFeeCents:3000n }),
        (error) => error.status === 409 && /hết lượt/.test(error.message));
});

test('free shipping uses shipping discount only and returns exact discount fields', async () => {
    const connection = voucherConnection({ voucher: { discount_type:'free_shipping',discount_value:'0.00',max_discount_amount:'20.00' } });
    const applied = await lockVoucherForOrder(connection, 'save', 100000n, { userId:44, shippingFeeCents:3000n });
    assert.equal(applied.discountCents, 0n);
    assert.equal(applied.shippingDiscountCents, 2000n);
});
