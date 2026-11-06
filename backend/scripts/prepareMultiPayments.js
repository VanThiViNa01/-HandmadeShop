const fs = require('node:fs');
const crypto = require('node:crypto');
const { requirePaymentSchema, cents } = require('../src/services/paymentService');

const definitions = {
    payment_stage: "ENUM('deposit','balance','full') NULL DEFAULT NULL",
    confirmed_by: 'BIGINT NULL DEFAULT NULL',
    confirmation_key: 'VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL',
    confirmation_paid_before: 'DECIMAL(12,2) NULL DEFAULT NULL',
};

async function preflight(connection) {
    const [identity] = await connection.execute('SELECT DATABASE() AS database_name');
    const [tables] = await connection.execute(`SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('orders','payments')`);
    if (tables.length !== 2 || tables.some((t) => t.ENGINE !== 'InnoDB')) throw new Error('orders/payments must exist and use InnoDB.');
    const [rows] = await connection.execute(`SELECT p.*, o.payment_status AS order_payment_status, o.total_amount AS order_total
        FROM payments p LEFT JOIN orders o ON o.id = p.order_id ORDER BY p.id`);
    const original = rows.map(({ order_payment_status, order_total, ...p }) => Object.fromEntries(
        Object.entries(p).filter(([key]) => !Object.hasOwn(definitions, key))));
    const paid = new Map();
    const anomalies = [];
    for (const row of rows) {
        if (row.order_total == null || cents(row.amount) <= 0n) throw new Error('Orphan or nonpositive payment: stop and reconcile.');
        if (row.status === 'paid') paid.set(String(row.order_id), (paid.get(String(row.order_id)) || 0n) + cents(row.amount));
        if (!row.order_payment_status || (row.status === 'paid' && !row.paid_at)) anomalies.push(row.id);
    }
    for (const row of rows) if ((paid.get(String(row.order_id)) || 0n) > cents(row.order_total)) throw new Error('Overpayment detected: stop and reconcile.');
    const [orders] = await connection.execute('SELECT * FROM orders ORDER BY id');
    return { database: identity[0].database_name, count: rows.length,
        historicalHash: crypto.createHash('sha256').update(JSON.stringify(original)).digest('hex'),
        orderCount: orders.length, orderHash: crypto.createHash('sha256').update(JSON.stringify(orders)).digest('hex'), anomalyPaymentIds: anomalies };
}

async function migrate(connection, { apply = false, authorized = false } = {}) {
    const before = await preflight(connection);
    if (!apply) return { mode: 'read-only', before };
    if (!authorized) throw new Error('Explicit migration authorization is required.');
    // Every statement is restartable. DDL commits independently in MariaDB.
    const [columns] = await connection.execute(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments'`);
    for (const [name, definition] of Object.entries(definitions)) {
        if (!columns.some((c) => c.COLUMN_NAME === name)) await connection.query(`ALTER TABLE payments ADD COLUMN ${name} ${definition}`);
    }
    const [orderColumns] = await connection.execute(`SELECT COLUMN_TYPE FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'payment_status'`);
    if (orderColumns[0]?.COLUMN_TYPE !== "enum('unpaid','pending','deposit_paid','paid','failed')") {
        throw new Error('Unexpected orders.payment_status definition. No automatic enum conversion is permitted.');
    }
    const [indexes] = await connection.execute('SHOW INDEX FROM payments');
    const add = async (name, sql) => {
        if (!indexes.some((i) => i.Key_name === name)) await connection.query(sql);
    };
    // Add the FK-supporting nonunique index BEFORE dropping the old unique index.
    await add('idx_payments_order', 'ALTER TABLE payments ADD INDEX idx_payments_order (order_id)');
    await add('uq_payments_stage', 'ALTER TABLE payments ADD UNIQUE INDEX uq_payments_stage (order_id, payment_stage)');
    await add('uq_payment_confirmation', 'ALTER TABLE payments ADD UNIQUE INDEX uq_payment_confirmation (confirmation_key)');
    if (indexes.some((i) => i.Key_name === 'uq_payments_order')) {
        await connection.query('ALTER TABLE payments DROP INDEX uq_payments_order');
    }
    await requirePaymentSchema(connection);
    const after = await preflight(connection);
    if (before.count !== after.count || before.historicalHash !== after.historicalHash
        || before.orderCount !== after.orderCount || before.orderHash !== after.orderHash) throw new Error('Historical order/payment data changed: keep writes stopped and investigate.');
    return { mode: 'applied', before, after };
}

async function main() {
    // No connection and no dotenv loading on import. No migration is run by app startup.
    require('dotenv').config();
    const apply = process.argv.includes('--apply');
    if (apply) {
        if (process.env.ALLOW_MULTI_PAYMENT_MIGRATION !== 'yes' || process.env.PAYMENT_WRITES_STOPPED !== 'yes'
            || process.env.PAYMENT_RESTORE_TESTED !== 'yes') throw new Error('Read PAYMENT_MIGRATION.md; authorization, maintenance and tested restore are required.');
        const backup = process.env.PAYMENT_BACKUP_PATH;
        if (!backup || !fs.existsSync(backup) || !fs.statSync(backup).isFile() || !fs.statSync(backup).size) throw new Error('A nonempty backup file is required.');
        const hash = crypto.createHash('sha256').update(fs.readFileSync(backup)).digest('hex');
        if (hash !== process.env.PAYMENT_BACKUP_SHA256) throw new Error('Backup SHA256 mismatch.');
    }
    const mysql = require('mysql2/promise');
    const connection = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER,
        password: process.env.DB_PASSWORD, database: process.env.DB_NAME, dateStrings: true });
    try { console.log(JSON.stringify(await migrate(connection, { apply, authorized: apply }), null, 2)); }
    finally { await connection.end(); }
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { migrate, preflight };
