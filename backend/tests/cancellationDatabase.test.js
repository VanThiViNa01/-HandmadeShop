const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { loadCancellationController, request, response } = require('./helpers/cancellationHarness');

test('isolated MariaDB cancellation controller transactions (legacy schema, no migration)',
    { skip: process.env.RUN_CANCELLATION_DB_TESTS !== 'yes' }, async (t) => {
    // No .env or application DB configuration is loaded here. Never selects a live DB.
    const mysql = require('mysql2/promise');
    if (!process.env.CANCEL_TEST_HOST || !process.env.CANCEL_TEST_USER) throw new Error('Explicit test-server credentials required');
    const name = `handmade_cancel_test_${crypto.randomBytes(8).toString('hex')}`;
    assert.match(name, /^handmade_cancel_test_[a-f0-9]{16}$/);
    const config = { host: process.env.CANCEL_TEST_HOST, user: process.env.CANCEL_TEST_USER,
        password: process.env.CANCEL_TEST_PASSWORD || '', dateStrings: true };
    const server = await mysql.createConnection(config);
    try { await server.query(`CREATE DATABASE \`${name}\``); } finally { await server.end(); }
    const db = mysql.createPool({ ...config, database: name, connectionLimit: 6 });
    console.log(`TEST_DATABASE=${name} (retained; no migration or live database writes)`);
    const controller = loadCancellationController(db);
    const admin = { id: 9, role: 'admin' };
    const call = async (method, id, body = {}, user = { id: 7, role: 'customer' }) => {
        const req = request(body, user); req.params.id = id;
        const res = response(); await controller[method](req, res); return res;
    };
    const getOrder = async (id) => (await db.execute('SELECT * FROM orders WHERE id=?', [id]))[0][0];
    const getPayments = async (id) => (await db.execute('SELECT * FROM payments WHERE order_id=? ORDER BY id', [id]))[0];
    const stock = async () => Number((await db.execute('SELECT stock_quantity FROM products WHERE id=1'))[0][0].stock_quantity);
    const seed = async (id, { custom = true, status = 'pending', paid = false, amount = '24501.00', state = 'pending', cancellation = 'none' } = {}) => {
        const conn = await db.getConnection();
        try {
            // Reproduce the old invalid enum only inside this dedicated test session.
            if (status === '') await conn.query("SET SESSION sql_mode = ''");
            await conn.execute('INSERT INTO orders(id,user_id,custom_request_id,payment_status,order_status,cancel_request_status) VALUES (?,7,?,?,?,?)', [id, custom ? id : null, status, state, cancellation]);
        } finally { if (status === '') await conn.query('SET SESSION sql_mode = DEFAULT'); conn.release(); }
        await db.execute('INSERT INTO payments(order_id,amount,status) VALUES (?,?,?)', [id, amount, paid ? 'paid' : 'pending']);
        if (!custom) await db.execute('INSERT INTO order_items VALUES (?,1,2)', [id]);
    };
    try {
        await db.query(`CREATE TABLE orders (
            id INT PRIMARY KEY, user_id INT NOT NULL, custom_request_id BIGINT NULL,
            payment_status ENUM('unpaid','pending','deposit_paid','paid','failed') NOT NULL,
            order_status ENUM('pending','confirmed','processing','ready','shipping','delivered','completed','cancelled') NOT NULL,
            cancel_request_status ENUM('none','pending','accepted','rejected') NOT NULL DEFAULT 'none',
            cancel_request_reason TEXT NULL, cancel_requested_at DATETIME NULL, cancel_request_decided_at DATETIME NULL,
            cancel_request_decision_note TEXT NULL, cancel_request_decided_by INT NULL) ENGINE=InnoDB`);
        await db.query("CREATE TABLE payments (id INT AUTO_INCREMENT PRIMARY KEY,order_id INT NOT NULL, amount DECIMAL(12,2) NOT NULL,status ENUM('unpaid','pending','paid','failed') NOT NULL,FOREIGN KEY(order_id) REFERENCES orders(id)) ENGINE=InnoDB");
        await db.query("CREATE TABLE products (id INT PRIMARY KEY,stock_quantity INT NOT NULL,status VARCHAR(20) NOT NULL) ENGINE=InnoDB");
        await db.query('CREATE TABLE order_items (order_id INT NOT NULL,product_id INT NOT NULL,quantity INT NOT NULL,PRIMARY KEY(order_id,product_id),FOREIGN KEY(order_id) REFERENCES orders(id),FOREIGN KEY(product_id) REFERENCES products(id)) ENGINE=InnoDB');
        await db.execute("INSERT INTO products VALUES (1,10,'active')");

        await t.test('unpaid customer/admin concurrent cancellation restores stock once', async () => {
            await seed(1, { custom: false }); const before = await stock(); const payments = await getPayments(1);
            const results = await Promise.all([call('cancelMyOrder',1),call('updateOrderStatus',1,{order_status:'cancelled'},admin)]);
            assert.equal(results.filter((r) => r.statusCode === 200).length,1);
            assert.equal(await stock(),before+2); assert.deepEqual(await getPayments(1),payments);
            assert.equal((await call('updateOrderStatus',1,{order_status:'pending'},admin)).statusCode,409);
        });
        await t.test('paid deposit/full and empty status reject every direct cancellation entry point', async () => {
            for (const [id,status,amount] of [[2,'deposit_paid','24501.00'],[3,'paid','64001.00'],[32,'','24501.00'],[4,'pending','24501.00']]) {
                await seed(id,{status,amount,paid:true}); const before = await getOrder(id); const payments = await getPayments(id);
                assert.equal((await call('cancelMyOrder',id)).statusCode,409);
                assert.equal((await call('updateOrderStatus',id,{order_status:'cancelled'},admin)).statusCode,409);
                assert.deepEqual(await getOrder(id),before); assert.deepEqual(await getPayments(id),payments);
            }
        });
        await t.test('empty-status fixture only uses controlled cancellation, duplicate requests and decisions are safe', async () => {
            const payments = await getPayments(32);
            const results = await Promise.all([call('requestCancelMyOrder',32,{reason:'please review'}),call('requestCancelMyOrder',32,{reason:'please review'})]);
            assert.equal(results.filter((r) => r.statusCode === 200).length,1);
            const decisions = await Promise.all([call('resolveOrderCancelRequest',32,{decision:'accepted',reason:'reviewed'},admin),call('resolveOrderCancelRequest',32,{decision:'accepted',reason:'reviewed'},admin)]);
            assert.equal(decisions.filter((r) => r.statusCode === 200).length,1);
            const order = await getOrder(32); assert.equal(order.order_status,'cancelled'); assert.equal(order.payment_status,'');
            assert.deepEqual(await getPayments(32),payments);
        });
        await t.test('ownership and terminal-state checks hold with actual SQL', async () => {
            await seed(5,{paid:true}); const before = await getOrder(5);
            assert.equal((await call('cancelMyOrder',5,{}, {id:8,role:'customer'})).statusCode,404);
            assert.equal((await call('requestCancelMyOrder',5,{reason:'cancel'},{id:8,role:'customer'})).statusCode,404);
            assert.deepEqual(await getOrder(5),before);
            await seed(6,{paid:true,state:'completed',cancellation:'pending'});
            assert.equal((await call('requestCancelMyOrder',6,{reason:'cancel'})).statusCode,400);
            assert.equal((await call('resolveOrderCancelRequest',6,{decision:'accepted',reason:'review'},admin)).statusCode,409);
        });
        await t.test('receipt confirmed before cancellation obtains order lock is observed', async () => {
            await seed(7,{custom:false}); const beforeStock = await stock();
            const writer = await db.getConnection();
            try {
                await writer.beginTransaction();
                await writer.execute('SELECT id FROM orders WHERE id=7 FOR UPDATE');
                await writer.execute("UPDATE payments SET status='paid' WHERE order_id=7");
                // Deliberately leave summary stale to simulate the reported anomaly.
                const cancellation = call('cancelMyOrder',7);
                await writer.commit();
                assert.equal((await cancellation).statusCode,409);
                assert.equal((await getOrder(7)).order_status,'pending'); assert.equal(await stock(),beforeStock);
            } finally { writer.release(); }
        });
        await t.test('write failure rolls back stock restoration and leaves receipts unchanged', async () => {
            await seed(8,{custom:false}); const before = await stock(); const payments = await getPayments(8);
            await db.query("CREATE TRIGGER cancellation_failure BEFORE UPDATE ON orders FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='cancellation rollback test'");
            assert.equal((await call('cancelMyOrder',8)).statusCode,500);
            assert.equal(await stock(),before); assert.equal((await getOrder(8)).order_status,'pending'); assert.deepEqual(await getPayments(8),payments);
            await db.query('DROP TRIGGER cancellation_failure');
        });
    } finally { await db.end(); }
});
