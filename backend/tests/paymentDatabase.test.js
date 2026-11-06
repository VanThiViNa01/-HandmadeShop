const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { migrate } = require('../scripts/prepareMultiPayments');
const { confirmPayment, requirePaymentSchema } = require('../src/services/paymentService');

test('isolated MariaDB: migration preservation/restart, concurrency, legacy, rollback and FK',
    { skip: process.env.RUN_PAYMENT_DB_TESTS !== 'yes' }, async () => {
    // No dotenv, no app database config. Only a new randomly named test database.
    const mysql = require('mysql2/promise');
    if (!process.env.PAYMENT_TEST_HOST || !process.env.PAYMENT_TEST_USER) throw new Error('Explicit test server credentials required');
    const name = `handmade_payment_test_${crypto.randomBytes(8).toString('hex')}`;
    assert.match(name, /^handmade_payment_test_[a-f0-9]{16}$/);
    const config = { host: process.env.PAYMENT_TEST_HOST, user: process.env.PAYMENT_TEST_USER,
        password: process.env.PAYMENT_TEST_PASSWORD || '', dateStrings: true };
    const server = await mysql.createConnection(config);
    try { await server.query(`CREATE DATABASE \`${name}\``); } finally { await server.end(); }
    const pool = mysql.createPool({ ...config, database: name, connectionLimit: 5 });
    const conn = await pool.getConnection();
    console.log(`TEST_DATABASE=${name} (retained for inspection; no production database selected)`);
    try {
        await conn.query(`CREATE TABLE orders (
            id BIGINT PRIMARY KEY, custom_request_id BIGINT NULL, subtotal DECIMAL(12,2) NOT NULL,
            shipping_fee DECIMAL(12,2) NOT NULL, total_amount DECIMAL(12,2) NOT NULL,
            payment_method ENUM('cod','bank_transfer') NULL,
            payment_status ENUM('unpaid','pending','deposit_paid','paid','failed') NOT NULL,
            order_status VARCHAR(30) NOT NULL DEFAULT 'pending') ENGINE=InnoDB`);
        await conn.query(`CREATE TABLE payments (
            id BIGINT AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL,
            payment_method ENUM('cod','bank_transfer') NOT NULL, amount DECIMAL(12,2) NOT NULL,
            status ENUM('unpaid','pending','paid','failed') NOT NULL DEFAULT 'pending',
            paid_at TIMESTAMP NULL DEFAULT NULL, transaction_code VARCHAR(100) NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_payments_order(order_id),
            CONSTRAINT fk_payments_order FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE) ENGINE=InnoDB`);
        await conn.execute("INSERT INTO orders VALUES (1, 10, 400000, 30000, 430000, 'bank_transfer', 'pending', 'pending')");
        await conn.execute("INSERT INTO payments(order_id,payment_method,amount,status,transaction_code) VALUES (1,'bank_transfer',200000,'pending','historical-ref')");
        await assert.rejects(requirePaymentSchema(conn), (e) => e.status === 503);
        const before = await migrate(conn);
        await assert.rejects(migrate(conn, { apply: true }), /authorization/);
        const result = await migrate(conn, { apply: true, authorized: true });
        assert.equal(result.after.historicalHash, before.before.historicalHash);
        assert.equal(result.after.count, 1);
        await requirePaymentSchema(conn);
        const rerun = await migrate(conn, { apply: true, authorized: true });
        assert.equal(rerun.after.historicalHash, result.after.historicalHash);
        const [[legacy]] = await conn.execute('SELECT * FROM payments WHERE order_id=1');
        assert.equal(legacy.payment_stage, null); assert.equal(legacy.transaction_code, 'historical-ref');

        const body = { payment_scope: 'deposit', amount: '200000.00', expected_paid_amount: '0.00', confirmation_key: 'real-db-deposit-0001' };
        const run = (orderId, body) => confirmPayment(pool, { orderId, adminId: 99, body });
        const concurrent = await Promise.all([run(1, body), run(1, body)]);
        assert.equal(concurrent.filter((r) => r.replayed).length, 1);
        await assert.rejects(run(1, { ...body, confirmation_key: 'second-deposit-new-key' }), (e) => e.status === 409);
        const [[deposit]] = await conn.execute('SELECT * FROM payments WHERE order_id=1');
        const balance = { payment_scope: 'balance', amount: '230000.00', expected_paid_amount: '200000.00', confirmation_key: 'real-db-balance-0001' };
        const races = await Promise.allSettled([run(1, balance), run(1, { ...balance, confirmation_key: 'real-db-balance-0002' })]);
        assert.equal(races.filter((r) => r.status === 'fulfilled').length, 1);
        const [[sum]] = await conn.execute("SELECT COUNT(*) AS total, SUM(amount) AS collected FROM payments WHERE order_id=1 AND status='paid'");
        assert.equal(sum.total, 2); assert.equal(sum.collected, '430000.00');
        const [[savedDeposit]] = await conn.execute('SELECT * FROM payments WHERE id=?', [deposit.id]);
        assert.deepEqual(savedDeposit, deposit);
        await assert.rejects(conn.execute("INSERT INTO payments(order_id,payment_method,amount,status,payment_stage) VALUES (1,'bank_transfer',200000,'pending','deposit')"), (e) => e.code === 'ER_DUP_ENTRY');
        await assert.rejects(conn.execute("INSERT INTO payments(order_id,payment_method,amount,status) VALUES (999,'cod',1,'pending')"), (e) => e.code === 'ER_NO_REFERENCED_ROW_2');

        // Historical paid deposit is preserved while collecting balance.
        await conn.execute("INSERT INTO orders VALUES (2, 20, 400000, 30000, 430000, 'bank_transfer', 'deposit_paid', 'pending')");
        await conn.execute("INSERT INTO payments(order_id,payment_method,amount,status,paid_at) VALUES (2,'bank_transfer',200000,'paid','2026-01-01')");
        const [[oldReceipt]] = await conn.execute('SELECT * FROM payments WHERE order_id=2');
        await run(2, { ...balance, confirmation_key: 'legacy-balance-confirm-01' });
        const [[unchanged]] = await conn.execute('SELECT * FROM payments WHERE id=?', [oldReceipt.id]);
        assert.deepEqual(unchanged, oldReceipt);

        // Simulate a write failure after receipt update: real transaction rollback.
        await conn.execute("INSERT INTO orders VALUES (3, 30, 400000, 30000, 430000, 'bank_transfer', 'pending', 'pending')");
        await conn.execute("INSERT INTO payments(order_id,payment_method,amount,status,payment_stage) VALUES (3,'bank_transfer',200000,'pending','deposit')");
        await conn.query("CREATE TRIGGER fail_test_order_update BEFORE UPDATE ON orders FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test rollback'");
        await assert.rejects(run(3, { ...body, confirmation_key: 'rollback-payment-test-01' }), /test rollback/);
        const [[notPaid]] = await conn.execute('SELECT * FROM payments WHERE order_id=3');
        assert.equal(notPaid.status, 'pending'); assert.equal(notPaid.confirmation_key, null);
        const [[notUpdated]] = await conn.execute('SELECT payment_status FROM orders WHERE id=3');
        assert.equal(notUpdated.payment_status, 'pending');
        await conn.query('DROP TRIGGER fail_test_order_update');
        // Real ordinary COD/bank transfer regression on the isolated DB.
        for (const [id, method] of [[4, 'cod'], [5, 'bank_transfer']]) {
            await conn.execute("INSERT INTO orders VALUES (?, NULL, 400000, 30000, 430000, ?, 'unpaid', 'pending')", [id, method]);
            await conn.execute("INSERT INTO payments(order_id,payment_method,amount,status,payment_stage) VALUES (?, ?, 430000,'unpaid','full')", [id, method]);
            const full = { payment_scope: 'full', amount: '430000.00', expected_paid_amount: '0.00', confirmation_key: `full-test-confirmation-${id}` };
            await run(id, full); assert.equal((await run(id, full)).replayed, true);
        }
        // Data anomaly must remain unchanged (including the empty legacy enum).
        await conn.query("SET SESSION sql_mode = ''");
        await conn.execute("INSERT INTO orders VALUES (6, 60, 49001, 15000, 64001, 'bank_transfer', '', 'pending')");
        await conn.execute("INSERT INTO payments(order_id,payment_method,amount,status,paid_at) VALUES (6,'bank_transfer',24501,'paid','2026-01-01')");
        await assert.rejects(run(6, { ...balance, amount: '39500.00', expected_paid_amount: '24501.00', confirmation_key: 'anomaly-blocked-test-01' }), (e) => e.status === 409);
        const [[anomaly]] = await conn.execute('SELECT payment_status FROM orders WHERE id=6');
        assert.equal(anomaly.payment_status, '');
    } finally { conn.release(); await pool.end(); }
});
