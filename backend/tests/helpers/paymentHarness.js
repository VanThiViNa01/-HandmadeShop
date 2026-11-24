const { requirePaymentSchema } = require('../../src/services/paymentService');
function schemaRows() {
    return [
        ['payments', 'payment_stage', "enum('deposit','balance','full')", 'YES'],
        ['payments', 'confirmation_key', 'varchar(64)', 'YES'],
        ['payments', 'confirmed_by', 'bigint(20)', 'YES'],
        ['payments', 'confirmation_paid_before', 'decimal(12,2)', 'YES'],
        ['payments', 'amount', 'decimal(12,2)', 'NO'],
        ['payments', 'paid_at', 'timestamp', 'YES'],
        ['orders', 'payment_status', "enum('unpaid','pending','deposit_paid','paid','failed')", 'NO'],
    ].map(([TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE]) => ({ TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE }));
}
const order = (patch = {}) => ({ id: 1, custom_request_id: 3, subtotal: '400000.00', shipping_fee: '30000.00', total_amount: '430000.00',
    payment_method: 'bank_transfer', payment_status: 'pending', order_status: 'pending', ...patch });
const pending = (patch = {}) => ({ id: 1, order_id: 1, payment_method: 'bank_transfer', amount: '200000.00', status: 'pending',
    payment_stage: 'deposit', paid_at: null, confirmation_key: null, confirmation_paid_before: null, ...patch });
const payload = (patch = {}) => ({ payment_scope: 'deposit', amount: '200000.00', expected_paid_amount: '0.00', confirmation_key: 'confirmation-test-0001', ...patch });

function harness({ initialOrder = order(), payments = [pending()], reports = [], incompatible = false, failOrderUpdate = false, failReportUpdate = false } = {}) {
    const store = { state: { orders: [initialOrder], payments, reports }, calls: [], tail: Promise.resolve() };
    const db = { async getConnection() {
        let local, unlock;
        return {
            async beginTransaction() {
                const previous = store.tail;
                store.tail = new Promise((resolve) => { unlock = resolve; });
                await previous;
                local = structuredClone(store.state);
            },
            async commit() { if (local) store.state = local; local = null; unlock?.(); unlock = null; },
            async rollback() { local = null; unlock?.(); unlock = null; }, release() {},
            async execute(sql, params = []) {
                store.calls.push(sql);
                if (sql.includes('COLLATION_NAME')) return [[{ COLLATION_NAME: 'ascii_bin' }]];
                if (sql.includes('information_schema.COLUMNS')) return [incompatible ? [] : schemaRows()];
                if (sql.includes('information_schema.TABLES')) return [[{ TABLE_NAME: 'orders', ENGINE: 'InnoDB' }, { TABLE_NAME: 'payments', ENGINE: 'InnoDB' }]];
                if (sql.includes('information_schema.STATISTICS')) return [[
                    { INDEX_NAME: 'stage', NON_UNIQUE: 0, COLUMN_NAME: 'order_id', SEQ_IN_INDEX: 1 },
                    { INDEX_NAME: 'stage', NON_UNIQUE: 0, COLUMN_NAME: 'payment_stage', SEQ_IN_INDEX: 2 },
                    { INDEX_NAME: 'key', NON_UNIQUE: 0, COLUMN_NAME: 'confirmation_key', SEQ_IN_INDEX: 1 },
                ]];
                if (!local) throw new Error('Transaction missing');
                if (sql.startsWith('SELECT * FROM orders')) return [local.orders.filter((o) => String(o.id) === String(params[0]))];
                if (sql.includes('WHERE confirmation_key =')) return [local.payments.filter((p) => p.confirmation_key === params[0])];
                if (sql.includes('FROM ordinary_transfer_reports')) return [local.reports.filter(r => String(r.order_id) === String(params[0])
                    && String(r.payment_id) === String(params[1]) && r.status === 'reported').slice(-1).map(r => ({ id: r.id }))];
                if (sql.startsWith('UPDATE ordinary_transfer_reports') && sql.includes("SET status = 'confirmed'")) {
                    if (failReportUpdate) throw new Error('Simulated report update failure');
                    const report = local.reports.find(r => String(r.id) === String(params[2]) && r.status === 'reported');
                    if (!report) return [{ affectedRows: 0 }];
                    Object.assign(report, { status: 'confirmed', reviewed_by: params[0], reviewed_at: '2026-11-23 00:00:00', review_note: params[1] });
                    return [{ affectedRows: 1 }];
                }
                if (sql.startsWith('SELECT * FROM payments')) return [local.payments.filter((p) => String(p.order_id) === String(params[0]))];
                if (sql.startsWith('UPDATE payments')) {
                    const p = local.payments.find((p) => p.id === params[4]);
                    if (!p || !['unpaid', 'pending'].includes(p.status)) return [{ affectedRows: 0 }];
                    Object.assign(p, { payment_stage: params[0], status: 'paid', paid_at: '2026-10-25 12:00:00', confirmed_by: params[1], confirmation_key: params[2], confirmation_paid_before: params[3] });
                    return [{ affectedRows: 1 }];
                }
                if (sql.startsWith('INSERT INTO payments')) {
                    const [order_id, payment_method, amount, payment_stage, confirmed_by, confirmation_key, confirmation_paid_before] = params;
                    local.payments.push({ id: local.payments.length + 1, order_id, payment_method, amount, payment_stage, confirmed_by, confirmation_key, confirmation_paid_before, status: 'paid', paid_at: '2026-10-25 12:00:00' });
                    return [{ insertId: local.payments.length }];
                }
                if (sql.startsWith('UPDATE orders')) {
                    if (failOrderUpdate) throw new Error('Simulated SQL failure');
                    if (sql.includes('SET payment_status = ?')) local.orders[0].payment_status = params[0];
                    else if (sql.includes("SET order_status = 'confirmed'")) local.orders[0].order_status = 'confirmed';
                    else if (sql.includes("SET order_status = 'completed'")) local.orders[0].order_status = 'completed';
                    else throw new Error(`Unrecognized orders update: ${sql}`);
                    return [{ affectedRows: 1 }];
                }
                throw new Error(`Unhandled SQL: ${sql}`);
            },
        };
    } };
    return { db, store };
}
module.exports = { harness, order, pending, payload, schemaRows, requirePaymentSchema };
