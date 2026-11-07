// Metadata-only compatibility gate. No connection is opened and no schema is changed here.
const { requirePaymentSchema } = require('./paymentService');
const tables = ['orders', 'payments', 'carts', 'cart_items', 'products', 'order_items'];
const fail = () => Object.assign(new Error('Checkout đơn thường tạm khóa: cấu trúc hoặc ràng buộc dữ liệu chưa tương thích.'), { status: 503 });
const integer = type => /^(bigint|int)(\(\d+\))?$/.test(type);
const decimal = type => type === 'decimal(12,2)';
const string = type => /^(varchar\(\d+\)|text)$/.test(type);
const requirements = {
    orders: { id: integer, user_id: integer, custom_request_id: integer, order_code: string,
        receiver_name: string, receiver_phone: string, shipping_address: string,
        subtotal: decimal, shipping_fee: decimal, total_amount: decimal, note: string,
        payment_method: type => type === "enum('cod','bank_transfer')",
        payment_status: type => ["enum('unpaid','pending','paid','failed')", "enum('unpaid','pending','deposit_paid','paid','failed')"].includes(type),
        order_status: type => type === "enum('pending','confirmed','processing','ready','shipping','delivered','completed','cancelled')" },
    payments: { id: integer, order_id: integer, amount: decimal,
        payment_method: type => type === "enum('cod','bank_transfer')",
        status: type => type === "enum('unpaid','pending','paid','failed')",
        paid_at: type => /^(timestamp|datetime)(\(\d+\))?$/.test(type) },
    carts: { id: integer, user_id: integer },
    cart_items: { id: integer, cart_id: integer, product_id: integer, quantity: integer },
    products: { id: integer, name: string, price: decimal, stock_quantity: integer,
        status: type => type === "enum('active','inactive','out_of_stock')" },
    order_items: { id: integer, order_id: integer, product_id: integer, product_name: string, price: decimal, quantity: integer, subtotal: decimal },
};
async function requireOrdinaryCheckoutSchema(connection) {
    const names = "('orders','payments','carts','cart_items','products','order_items')";
    const [engines] = await connection.execute('SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ' + names);
    if (engines.length !== tables.length || tables.some(table => !engines.some(row => row.TABLE_NAME === table && row.ENGINE === 'InnoDB'))) throw fail();
    const [columns] = await connection.execute('SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ' + names);
    const get = (table, name) => columns.find(row => row.TABLE_NAME === table && row.COLUMN_NAME === name);
    for (const table of tables) {
        for (const [name, valid] of Object.entries(requirements[table])) {
            if (!valid(get(table, name)?.COLUMN_TYPE || '')) throw fail();
        }
        if (!get(table, 'id').EXTRA?.includes('auto_increment')) throw fail();
    }
    const paidAt = get('payments', 'paid_at');
    if (get('orders', 'custom_request_id').IS_NULLABLE !== 'YES' || paidAt.IS_NULLABLE !== 'YES'
        || ![null, 'NULL'].includes(paidAt.COLUMN_DEFAULT) || /GENERATED/i.test(paidAt.EXTRA || '')) throw fail();
    const [indexes] = await connection.execute('SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ' + names);
    const keys = new Map();
    for (const row of indexes.filter(row => Number(row.NON_UNIQUE) === 0)) {
        const name = row.TABLE_NAME + ':' + row.INDEX_NAME;
        if (!keys.has(name)) keys.set(name, []);
        keys.get(name).push(row);
    }
    const unique = (table, columns) => [...keys.values()].some(rows => rows[0].TABLE_NAME === table
        && rows.slice().sort((a,b) => a.SEQ_IN_INDEX - b.SEQ_IN_INDEX).map(row => row.COLUMN_NAME).join(',') === columns);
    if (tables.some(table => !keys.get(table + ':PRIMARY') || !unique(table, 'id'))
        || !unique('carts', 'user_id') || !unique('cart_items', 'cart_id,product_id') || !unique('orders', 'order_code')) throw fail();
    const [foreignKeys] = await connection.execute('SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME, (REFERENCED_TABLE_SCHEMA = DATABASE()) AS LOCAL_REFERENCE FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ' + names + ' AND REFERENCED_TABLE_NAME IS NOT NULL');
    for (const [table, column, parent] of [['orders','user_id','users'], ['payments','order_id','orders'],
        ['carts','user_id','users'], ['cart_items','cart_id','carts'], ['cart_items','product_id','products'],
        ['order_items','order_id','orders'], ['order_items','product_id','products']]) {
        if (!foreignKeys.some(row => row.TABLE_NAME === table && row.COLUMN_NAME === column && row.REFERENCED_TABLE_NAME === parent
            && row.REFERENCED_COLUMN_NAME === 'id' && Number(row.LOCAL_REFERENCE) === 1)) throw fail();
    }
    const [triggers] = await connection.execute('SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE IN ' + names);
    if (triggers.length) throw fail(); // Unknown writers must be reviewed, never silently ignored.
    const metadata = ['payment_stage', 'confirmed_by', 'confirmation_key', 'confirmation_paid_before'];
    const present = metadata.filter(name => get('payments', name));
    let mode;
    if (present.length === 0 && unique('payments', 'order_id')) mode = 'legacy';
    else if (present.length === metadata.length) {
        await requirePaymentSchema(connection); // Full existing multi-payment gate remains mandatory.
        mode = 'multi';
    } else throw fail();
    // Refuse required extra columns rather than guessing values for an unfamiliar schema.
    const inserted = { orders: ['user_id','custom_request_id','order_code','receiver_name','receiver_phone','shipping_address','subtotal','shipping_fee','total_amount','payment_method','payment_status','order_status','note'],
        payments: ['order_id','payment_method','amount','status', ...(mode === 'multi' ? ['payment_stage'] : [])],
        order_items: ['order_id','product_id','product_name','price','quantity','subtotal'] };
    for (const [table, names] of Object.entries(inserted)) {
        if (columns.some(row => row.TABLE_NAME === table && !names.includes(row.COLUMN_NAME) && row.IS_NULLABLE === 'NO'
            && row.COLUMN_DEFAULT == null && !/auto_increment|GENERATED/i.test(row.EXTRA || ''))) throw fail();
    }
    return mode;
}

async function requireBuyNowCheckoutSchema(connection) {
    const mode = await requireOrdinaryCheckoutSchema(connection);
    const [columns] = await connection.execute(`SELECT DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, CHARACTER_OCTET_LENGTH, CHARACTER_SET_NAME
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'note'`);
    const note = columns[0];
    // The longest accepted marker is 10 framing characters plus an 80-character key.
    // Require room for it even when the customer's note is empty; per-request note
    // capacity is checked before opening the write transaction.
    if (!note || !['varchar', 'text'].includes(note.DATA_TYPE)
        || !['utf8mb4', 'utf8', 'utf8mb3'].includes(note.CHARACTER_SET_NAME)
        || Number(note.CHARACTER_MAXIMUM_LENGTH || 0) < 90
        || Number(note.CHARACTER_OCTET_LENGTH || 0) < 90) throw fail();
    return {
        mode,
        noteMaxCharacters: Number(note.CHARACTER_MAXIMUM_LENGTH),
        noteMaxBytes: Number(note.CHARACTER_OCTET_LENGTH),
        noteCharacterSet: note.CHARACTER_SET_NAME,
    };
}

module.exports = { requireOrdinaryCheckoutSchema, requireBuyNowCheckoutSchema };
