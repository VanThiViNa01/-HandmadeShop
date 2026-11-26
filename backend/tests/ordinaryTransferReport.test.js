const test = require('node:test');
const assert = require('node:assert/strict');
const { submitTransferReport, markReportNotReceived, listPendingTransferReports } = require('../src/services/ordinaryTransferReportService');

const makeOrder = patch => ({ id: 10, user_id: 7, order_code: 'DH000010', custom_request_id: null,
  payment_method: 'bank_transfer', payment_status: 'pending', order_status: 'pending', cancel_request_status: 'none',
  subtotal: '200000.00', shipping_fee: '30000.00', total_amount: '230000.00', discount_amount: '0.00', ...patch });
const makePayment = patch => ({ id: 20, order_id: 10, payment_method: 'bank_transfer', amount: '230000.00',
  status: 'pending', paid_at: null, payment_stage: 'full', ...patch });

function memoryPool({ order = makeOrder(), payments = [makePayment()], table = true } = {}) {
  const state = { order: structuredClone(order), payments: structuredClone(payments), reports: [], nextId: 1 };
  let transactionTail = Promise.resolve();
  const pool = {
    state,
    async execute(sql, params = []) { return execute(sql, params); },
    async getConnection() {
      let releaseLock = null;
      return {
        async beginTransaction() {
          const previous = transactionTail;
          transactionTail = new Promise(resolve => { releaseLock = resolve; });
          await previous;
        },
        async commit() { releaseLock?.(); releaseLock = null; },
        async rollback() { releaseLock?.(); releaseLock = null; },
        release() { releaseLock?.(); releaseLock = null; },
        async execute(sql, params = []) { return execute(sql, params); }
      };
    }
  };
  async function execute(sql, params) {
    if (sql.includes('information_schema.TABLES')) return [table ? [{ TABLE_NAME: 'ordinary_transfer_reports' }] : []];
    if (sql.includes('FROM orders WHERE id = ? AND user_id = ?')) {
      const found = state.order && String(state.order.id) === String(params[0]) && String(state.order.user_id) === String(params[1]);
      return [found ? [structuredClone(state.order)] : []];
    }
    if (sql.includes('FROM orders WHERE id = ? LIMIT 1 FOR UPDATE')) return [state.order && String(state.order.id) === String(params[0]) ? [structuredClone(state.order)] : []];
    if (sql.includes('FROM payments WHERE order_id = ?')) return [structuredClone(state.payments.filter(row => String(row.order_id) === String(params[0])))];
    if (sql.includes('SELECT id, status, reported_at, review_note FROM ordinary_transfer_reports')) {
      const rows = state.reports.filter(row => String(row.order_id) === String(params[0]) && String(row.payment_id) === String(params[1]));
      return [rows.length ? [structuredClone(rows.at(-1))] : []];
    }
    if (sql.includes('SELECT id, reported_at FROM ordinary_transfer_reports WHERE id = ?')) {
      return [state.reports.filter(row => String(row.id) === String(params[0])).map(({ id, reported_at }) => ({ id, reported_at }))];
    }
    if (sql.startsWith('INSERT INTO ordinary_transfer_reports')) {
      const [order_id, payment_id, customer_user_id, order_code_snapshot, amount_snapshot] = params;
      const id = state.nextId++;
      state.reports.push({ id, order_id, payment_id, customer_user_id, order_code_snapshot, amount_snapshot,
        status: 'reported', reported_at: new Date('2026-11-23T00:00:00.000Z'), reviewed_by: null, reviewed_at: null });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (sql === 'SELECT order_id FROM ordinary_transfer_reports WHERE id = ? LIMIT 1') {
      const row = state.reports.find(item => String(item.id) === String(params[0]));
      return [row ? [{ order_id: row.order_id }] : []];
    }
    if (sql.includes('SELECT id, payment_id, customer_user_id, status FROM ordinary_transfer_reports')) {
      const row = state.reports.find(item => String(item.id) === String(params[0]) && String(item.order_id) === String(params[1]));
      return [row ? [structuredClone(row)] : []];
    }
    if (sql.includes("SET status = 'not_received'")) {
      const row = state.reports.find(item => String(item.id) === String(params[1]));
      if (!row || row.status !== 'reported') return [{ affectedRows: 0 }];
      row.status = 'not_received'; row.reviewed_by = params[0]; row.reviewed_at = new Date();
      return [{ affectedRows: 1 }];
    }
    if (sql.includes("WHERE r.status = 'reported'")) return [state.reports.filter(row => row.status === 'reported')];
    throw new Error(`Unexpected SQL: ${sql}`);
  }
  return pool;
}

test('customer report is durable state only; it never marks order/payment paid', async () => {
  const pool = memoryPool(); const notifications = [];
  const result = await submitTransferReport(pool, { orderId: 10, userId: 7 }, { env: {}, notifyAdmin: async event => notifications.push(event) });
  assert.equal(result.replayed, false); assert.equal(pool.state.reports.length, 1);
  assert.equal(pool.state.reports[0].status, 'reported');
  assert.equal(pool.state.payments[0].status, 'pending'); assert.equal(pool.state.order.payment_status, 'pending');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notifications.length, 1); assert.match(notifications[0].message, /DH000010/); assert.match(notifications[0].message, /230/);
});

test('duplicate and concurrent customer submissions create one pending report and one notification', async () => {
  const pool = memoryPool(); const notifications = [];
  const options = { env: {}, notifyAdmin: async event => notifications.push(event) };
  const results = await Promise.all(Array.from({ length: 5 }, () => submitTransferReport(pool, { orderId: 10, userId: 7 }, options)));
  assert.equal(pool.state.reports.length, 1); assert.equal(results.filter(result => !result.replayed).length, 1);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(notifications.length, 1);
});

test('customer ownership, COD, handmade, cancelled and missing-table cases fail closed', async () => {
  await assert.rejects(submitTransferReport(memoryPool(), { orderId: 10, userId: 8 }), error => error.status === 404);
  for (const orderPatch of [{ payment_method: 'cod' }, { custom_request_id: 88 }, { order_status: 'cancelled' }, { cancel_request_status: 'pending' }]) {
    await assert.rejects(submitTransferReport(memoryPool({ order: makeOrder(orderPatch) }), { orderId: 10, userId: 7 }), error => error.status === 409);
  }
  await assert.rejects(submitTransferReport(memoryPool({ table: false }), { orderId: 10, userId: 7 }), error => error.status === 503);
});

test('not received keeps payment unpaid and allows a new report cycle', async () => {
  const pool = memoryPool(); const customerNotifications = [];
  await submitTransferReport(pool, { orderId: 10, userId: 7 }, { env: {}, notifyAdmin: async () => true });
  const result = await markReportNotReceived(pool, { reportId: 1, adminId: 99 }, { notifyCustomer: async event => customerNotifications.push(event) });
  assert.equal(result.order_id, 10); assert.equal(pool.state.reports[0].status, 'not_received');
  assert.equal(pool.state.payments[0].status, 'pending'); assert.equal(pool.state.order.payment_status, 'pending');
  const next = await submitTransferReport(pool, { orderId: 10, userId: 7 }, { env: {}, notifyAdmin: async () => true });
  assert.equal(next.replayed, false); assert.equal(pool.state.reports.length, 2);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(customerNotifications.length, 1);
});

test('admin cannot mark a paid transfer as not received; pending queue reads directly from reports', async () => {
  const pool = memoryPool();
  await submitTransferReport(pool, { orderId: 10, userId: 7 }, { env: {}, notifyAdmin: async () => true });
  pool.state.payments[0].status = 'paid'; pool.state.payments[0].paid_at = new Date(); pool.state.order.payment_status = 'paid';
  await assert.rejects(markReportNotReceived(pool, { reportId: 1, adminId: 99 }), error => error.status === 409);
  assert.equal((await listPendingTransferReports(pool)).length, 1);
});
