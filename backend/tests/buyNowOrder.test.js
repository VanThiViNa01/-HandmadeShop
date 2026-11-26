const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

function createHarness({ product = {}, stock = 8, failAt = null, noteCapacity = { characters: 1000, bytes: 4000 }, truncateNote = false, coordinateReady = false } = {}) {
    const state = {
        orders: [], orderItems: [], payments: [], stock,
        cart: [{ cart_item_id: 501, product_id: 99, quantity: 2 }],
        nextOrderId: 70,
    };
    const productRow = { product_id: 40, name: 'Túi len thật', price: '125000.00', stock_quantity: stock, status: 'active', ...product };
    const lockTails = new Map();
    const coordinateMetadata = (table) => {
        if (!coordinateReady) return [];
        const names = table === 'addresses' ? ['latitude', 'longitude'] : ['shipping_latitude', 'shipping_longitude'];
        return names.map(COLUMN_NAME => ({ COLUMN_NAME, COLUMN_TYPE: 'decimal(10,7)', IS_NULLABLE: 'YES' }));
    };
    const acquireUserLock = async (userId, connection) => {
        const previous = lockTails.get(userId) || Promise.resolve();
        let release;
        const current = new Promise((resolve) => { release = resolve; });
        lockTails.set(userId, current);
        await previous;
        connection.releaseUserLock = () => {
            release();
            if (lockTails.get(userId) === current) lockTails.delete(userId);
        };
    };

    const db = {
        async getConnection() {
            const tx = { orders: [], items: [], payments: [], removedCartIds: [], stock: state.stock };
            let active = false;
            const connection = {
                async beginTransaction() { active = true; },
                async execute(sql, params = []) {
                    if (sql.includes('COLUMN_NAME IN (?, ?)')) return [coordinateMetadata(params[0])];
                    if (sql.includes('information_schema.COLUMNS')) return [[]];
                    if (sql.includes('FROM users WHERE id')) {
                        await acquireUserLock(Number(params[0]), connection);
                        return [[{ id: Number(params[0]) }]];
                    }
                    if (sql.includes('FROM carts WHERE user_id')) return [[{ id: 1 }]];
                    if (sql.includes('FROM cart_items ci JOIN products p')) {
                        const selected = new Set(params.slice(1).map(Number));
                        return [state.cart.filter(item => selected.has(item.cart_item_id)).map(item => ({ ...productRow,
                            cart_item_id: item.cart_item_id, product_id: 40, quantity: item.quantity, stock_quantity: tx.stock }))];
                    }
                    if (sql.includes('FROM orders WHERE user_id') && sql.includes('RIGHT(note')) {
                        return [state.orders.filter((order) => order.user_id === Number(params[0]) && order.note?.endsWith(params[2])).slice(0, 2)];
                    }
                    if (sql.startsWith('SELECT note FROM orders WHERE id')) {
                        const order = tx.orders.find((item) => item.id === Number(params[0]));
                        return [order ? [{ note: order.note }] : []];
                    }
                    if (sql.includes('FROM order_items WHERE order_id')) {
                        return [state.orderItems.filter((item) => item.order_id === Number(params[0]))];
                    }
                    if (sql.includes('FROM products WHERE id = ?')) {
                        return productRow.product_id === Number(params[0]) ? [[{ ...productRow, stock_quantity: tx.stock }]] : [[]];
                    }
                    if (sql.startsWith('INSERT INTO orders')) {
                        const id = state.nextOrderId++;
                        tx.orders.push({ id, user_id: Number(params[0]), order_code: params[1], receiver_name: params[2],
                            receiver_phone: params[3], shipping_address: params[4], subtotal: params[5], shipping_fee: params[6],
                            total_amount: params[7], payment_method: params[8], payment_status: params[9], order_status: 'pending',
                            note: truncateNote ? String(params[10]).slice(0, -1) : params[10],
                            shipping_latitude: coordinateReady ? params[11] : null,
                            shipping_longitude: coordinateReady ? params[12] : null,
                            custom_request_id: null, cancel_request_status: 'none' });
                        return [{ insertId: id, affectedRows: 1 }];
                    }
                    if (sql.startsWith('UPDATE orders SET order_code')) {
                        const order = tx.orders.find((item) => item.id === Number(params[1]));
                        if (order) order.order_code = params[0];
                        return [{ affectedRows: order ? 1 : 0 }];
                    }
                    if (sql.startsWith('INSERT INTO order_items')) {
                        if (failAt === 'item') throw new Error('mock item failure');
                        tx.items.push({ order_id: Number(params[0]), product_id: Number(params[1]), product_name: params[2],
                            price: params[3], quantity: Number(params[4]), subtotal: params[5] });
                        return [{ insertId: tx.items.length, affectedRows: 1 }];
                    }
                    if (sql.startsWith('UPDATE products SET')) {
                        const qty = Number(params[0]);
                        if (failAt === 'stock' || productRow.status !== 'active' || tx.stock < qty) return [{ affectedRows: 0 }];
                        tx.stock -= qty;
                        return [{ affectedRows: 1 }];
                    }
                    if (sql.startsWith('INSERT INTO payments')) {
                        if (failAt === 'payment') throw new Error('mock payment failure');
                        tx.payments.push({ order_id: Number(params[0]), payment_method: params[1], amount: params[2], status: params[3], payment_stage: 'full' });
                        return [{ insertId: tx.payments.length, affectedRows: 1 }];
                    }
                    if (sql.startsWith('DELETE FROM cart_items')) {
                        const selected = params.slice(1).map(Number);
                        tx.removedCartIds.push(...selected);
                        return [{ affectedRows: selected.length }];
                    }
                    throw new Error(`Unexpected transaction SQL: ${sql}`);
                },
                async commit() {
                    if (failAt === 'commit') throw new Error('mock commit failure');
                    state.orders.push(...tx.orders);
                    state.orderItems.push(...tx.items);
                    state.payments.push(...tx.payments);
                    state.stock = tx.stock;
                    state.cart = state.cart.filter(item => !tx.removedCartIds.includes(item.cart_item_id));
                    active = false;
                    connection.releaseUserLock?.();
                },
                async rollback() {
                    active = false;
                    connection.releaseUserLock?.();
                },
                release() { if (active) throw new Error('Connection released with active transaction'); },
            };
            return connection;
        },
        async execute(sql, params = []) {
            if (sql.includes('COLUMN_NAME IN (?, ?)')) return [coordinateMetadata(params[0])];
            if (sql.includes('information_schema.COLUMNS')) return [[]];
            if (sql.includes('FROM orders o') && sql.includes('JOIN users')) {
                const order = state.orders.find((item) => item.id === Number(params[0]) && (!params[1] || item.user_id === Number(params[1])));
                return [order ? [{ ...order, customer_name: 'Test customer', customer_email: 'test@example.invalid' }] : []];
            }
            if (sql.includes('FROM order_items oi')) {
                return [state.orderItems.filter((item) => item.order_id === Number(params[1])).map((item) => ({ ...item,
                    id: item.order_id, image_url: null, review_id: null, review_rating: null, review_comment: null, review_created_at: null }))];
            }
            if (sql.includes('FROM payments') && sql.includes('WHERE order_id')) return [state.payments.filter((item) => item.order_id === Number(params[0]))];
            throw new Error(`Unexpected pool SQL: ${sql}`);
        },
    };

    const payment = {
        requirePaymentSchema: async () => {},
        paymentView: (order, payments) => ({ payment_schema_ready: true, next_payment_stage: 'full', next_payment_amount: order.total_amount, payment_blocked_reason: null }),
        paymentState: (order, payments) => ({ paid: 0n, total: BigInt(Math.round(Number(order.total_amount) * 100)) }),
        confirmPayment: async () => {}, depositCents: (amount) => BigInt(Math.round(Number(amount) * 50)),
        decimal: (cents) => `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`,
        cents: (amount) => BigInt(Math.round(Number(amount) * 100)),
    };
    const ordinaryCheckout = {
        requireOrdinaryCheckoutSchema: async () => 'multi',
        requireBuyNowCheckoutSchema: async () => {
            if (noteCapacity.characters < 90 || noteCapacity.bytes < 90) throw Object.assign(new Error('mock incompatible note column'), { status: 503 });
            return { mode: 'multi', noteMaxCharacters: noteCapacity.characters, noteMaxBytes: noteCapacity.bytes, noteCharacterSet: 'utf8mb4' };
        },
    };
    const dependencies = {
        '../config/database': db,
        '../services/paymentService': payment,
        '../utils/handmadeOrderMoney': { calculateHandmadeOrderMoney: () => ({}) },
        '../services/bankTransferQrConfig': { getPublicBankTransferQrConfig: () => ({ mode: 'demo' }) },
        '../services/ordinaryCheckoutService': ordinaryCheckout,
        '../services/notificationService': { createForUser: () => {}, notifyAdmins: () => {} },
        '../utils/deliveryCoordinates': {
            coordinateColumnsState: async () => ({ available: coordinateReady }),
            coordinateRequestPresent: (body) => body.latitude != null || body.longitude != null,
            deliveryCoordinateCapability: async () => coordinateReady,
            readCoordinatePair: (body) => {
                const hasLatitude = body.latitude != null && body.latitude !== '';
                const hasLongitude = body.longitude != null && body.longitude !== '';
                if (hasLatitude !== hasLongitude) throw Object.assign(new Error('Incomplete coordinate pair'), { status: 400 });
                if (!hasLatitude) return { latitude: null, longitude: null };
                const latitude = Number(body.latitude), longitude = Number(body.longitude);
                if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw Object.assign(new Error('Invalid coordinate pair'), { status: 400 });
                return { latitude: Number(latitude.toFixed(7)), longitude: Number(longitude.toFixed(7)) };
            },
        },
        '../services/loyaltyService': {
            createLoyaltyService: () => ({ environment: () => 'demo', awardForCompletedOrder: async () => null }),
            calculateEarnedPoints: () => 0,
        },
    };
    const controllerPath = path.resolve(__dirname, '../src/controllers/orderController.js');
    delete require.cache[controllerPath];
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (parent?.filename === controllerPath && dependencies[request]) return dependencies[request];
        return originalLoad.call(this, request, parent, isMain);
    };
    let controller;
    try { controller = require(controllerPath); } finally { Module._load = originalLoad; }
    return { state, controller };
}

const validBody = (overrides = {}) => ({
    product_id: 40, quantity: 2, idempotency_key: 'b8b6b8a8-1c03-4e43-8a67-3e44ec201234',
    receiver_name: 'Nguyen Test', receiver_phone: '0900000000', shipping_address: 'Dia chi test',
    payment_method: 'cod', note: 'Goi can than', price: 1, total_amount: 1, ...overrides,
});
const invoke = async (controller, body, userId = 5) => {
    const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await controller.createBuyNowOrder({ body, user: { id: userId } }, res);
    return res;
};
const invokeCart = async (controller, body, userId = 5) => {
    const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await controller.createOrder({ body, user: { id: userId } }, res);
    return res;
};

test('Buy Now creates from current database price and leaves the existing cart unchanged', async () => {
    const { state, controller } = createHarness();
    const priorCart = structuredClone(state.cart);
    const response = await invoke(controller, validBody());
    assert.equal(response.statusCode, 201);
    assert.equal(response.body.data.subtotal, '250000.00');
    assert.equal(response.body.data.shipping_fee, '30000.00');
    assert.equal(response.body.data.total_amount, '280000.00');
    assert.equal(state.orders.length, 1);
    assert.deepEqual(state.orderItems.map(({ product_id, quantity, price }) => ({ product_id, quantity, price })), [
        { product_id: 40, quantity: 2, price: '125000.00' },
    ]);
    assert.equal(state.stock, 6);
    assert.deepEqual(state.cart, priorCart);
});

test('Buy Now snapshots a valid pin when schema supports it and rejects an invalid pair before writes', async () => {
    const { state, controller } = createHarness({ coordinateReady: true });
    const response = await invoke(controller, validBody({ latitude: 16.02, longitude: 108.12 }));
    assert.equal(response.statusCode, 201);
    assert.equal(state.orders[0].shipping_latitude, 16.02);
    assert.equal(state.orders[0].shipping_longitude, 108.12);
    const other = createHarness({ coordinateReady: true });
    const invalid = await invoke(other.controller, validBody({ latitude: 16.02 }));
    assert.equal(invalid.statusCode, 400);
    assert.equal(other.state.orders.length, 0);
});

test('cart checkout stores a coordinate snapshot while consuming only selected cart rows', async () => {
    const { state, controller } = createHarness({ coordinateReady: true });
    state.cart = [{ cart_item_id: 501, product_id: 40, quantity: 2 }, { cart_item_id: 502, product_id: 99, quantity: 1 }];
    const response = await invokeCart(controller, { receiver_name: 'Nguyen Test', receiver_phone: '0900000000',
        shipping_address: 'Dia chi test', payment_method: 'cod', cart_item_ids: [501], latitude: 16.02, longitude: 108.12 });
    assert.equal(response.statusCode, 201);
    assert.equal(state.orders[0].shipping_latitude, 16.02);
    assert.equal(state.orders[0].shipping_longitude, 108.12);
    assert.equal(state.orders[0].shipping_address, 'Dia chi test');
    assert.deepEqual(state.cart.map(item => item.cart_item_id), [502]);
});

test('Buy Now idempotent replay compares nullable and saved coordinate snapshots correctly', async () => {
    const withoutPin = createHarness({ coordinateReady: true });
    const textOnlyBody = validBody();
    assert.equal((await invoke(withoutPin.controller, textOnlyBody)).statusCode, 201);
    assert.equal((await invoke(withoutPin.controller, textOnlyBody)).statusCode, 200);
    assert.equal(withoutPin.state.orders.length, 1);

    const withPin = createHarness({ coordinateReady: true });
    const pinnedBody = validBody({ latitude: 16.02, longitude: 108.12 });
    assert.equal((await invoke(withPin.controller, pinnedBody)).statusCode, 201);
    assert.equal((await invoke(withPin.controller, pinnedBody)).statusCode, 200);
    assert.equal(withPin.state.orders.length, 1);
    assert.equal((await invoke(withPin.controller, { ...pinnedBody, longitude: 108.13 })).statusCode, 409);
    assert.equal(withPin.state.orders.length, 1);
});

test('same idempotency key is replay-safe and concurrent submissions create one order', async () => {
    const { state, controller } = createHarness();
    const body = validBody();
    const [first, second] = await Promise.all([invoke(controller, body), invoke(controller, body)]);
    assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 201]);
    assert.equal(state.orders.length, 1);
    assert.equal(state.orderItems.length, 1);
    assert.equal(state.payments.length, 1);
    assert.equal(state.stock, 6);
});

test('longest accepted idempotency key is stored intact and only matched at the note suffix', async () => {
    const { state, controller } = createHarness();
    const key = 'K'.repeat(80);
    const body = validBody({ idempotency_key: key, note: '[[LNBN1:decoy-marker-in-user-note]]' });
    const response = await invoke(controller, body);
    assert.equal(response.statusCode, 201);
    assert.equal(state.orders.length, 1);
    assert.equal(state.orders[0].note.endsWith(`[[LNBN1:${key}]]`), true);
    assert.equal((await invoke(controller, body)).statusCode, 200);
    assert.equal(state.orders.length, 1);
});

test('idempotency key longer than the accepted maximum is rejected before writes', async () => {
    const { state, controller } = createHarness();
    const response = await invoke(controller, validBody({ idempotency_key: 'K'.repeat(81) }));
    assert.equal(response.statusCode, 400);
    assert.equal(state.orders.length, 0);
    assert.equal(state.payments.length, 0);
});

test('note near its schema limit is accepted exactly and rejected when one character over', async () => {
    const key = 'K'.repeat(20); // marker is 30 characters; newline plus 69 chars fills the column.
    const { state, controller } = createHarness({ noteCapacity: { characters: 100, bytes: 100 } });
    const fits = await invoke(controller, validBody({ idempotency_key: key, note: 'x'.repeat(69) }));
    assert.equal(fits.statusCode, 201);
    assert.equal(Array.from(state.orders[0].note).length, 100);

    const { state: fullState, controller: fullController } = createHarness({ noteCapacity: { characters: 100, bytes: 100 } });
    const tooLong = await invoke(fullController, validBody({ idempotency_key: key, note: 'x'.repeat(70) }));
    assert.equal(tooLong.statusCode, 400);
    assert.equal(fullState.orders.length, 0);
    assert.equal(fullState.payments.length, 0);
});

test('a database round-trip that truncates the note is rolled back before commit', async () => {
    const { state, controller } = createHarness({ truncateNote: true });
    const response = await invoke(controller, validBody());
    assert.equal(response.statusCode, 503);
    assert.equal(state.orders.length, 0);
    assert.equal(state.orderItems.length, 0);
    assert.equal(state.payments.length, 0);
    assert.equal(state.stock, 8);
});

test('schema without room for the longest valid marker is rejected before writes', async () => {
    const { state, controller } = createHarness({ noteCapacity: { characters: 89, bytes: 1000 } });
    const response = await invoke(controller, validBody());
    assert.equal(response.statusCode, 503);
    assert.equal(state.orders.length, 0);
    assert.equal(state.payments.length, 0);
    assert.equal(state.stock, 8);
});

test('reusing a key with different order details is rejected; a new key is required', async () => {
    const { state, controller } = createHarness();
    assert.equal((await invoke(controller, validBody())).statusCode, 201);
    const replay = await invoke(controller, validBody({ quantity: 3 }));
    assert.equal(replay.statusCode, 409);
    assert.equal(state.orders.length, 1);
});

test('Buy Now rejects inactive and insufficient-stock products without creating an order', async () => {
    for (const options of [{ stock: 1 }, { stock: 8, product: { status: 'inactive' } }]) {
        const { state, controller } = createHarness(options);
        const response = await invoke(controller, validBody());
        assert.ok([400, 404].includes(response.statusCode));
        assert.equal(state.orders.length, 0);
        assert.equal(state.payments.length, 0);
    }
});

test('Buy Now rolls back order, payment and stock together when a transactional write fails', async () => {
    for (const failAt of ['item', 'stock', 'payment', 'commit']) {
        const { state, controller } = createHarness({ failAt });
        const before = { stock: state.stock, cart: structuredClone(state.cart) };
        const response = await invoke(controller, validBody());
        assert.equal(response.statusCode, failAt === 'stock' ? 409 : 500);
        assert.equal(state.orders.length, 0);
        assert.equal(state.orderItems.length, 0);
        assert.equal(state.payments.length, 0);
        assert.equal(state.stock, before.stock);
        assert.deepEqual(state.cart, before.cart);
    }
});

test('COD and bank transfer keep their existing initial unpaid/pending payment states', async () => {
    for (const [method, expected] of [['cod', 'unpaid'], ['bank_transfer', 'pending']]) {
        const { state, controller } = createHarness();
        const response = await invoke(controller, validBody({ payment_method: method }));
        assert.equal(response.statusCode, 201);
        assert.equal(state.orders[0].payment_status, expected);
        assert.equal(state.payments[0].status, expected);
    }
});
