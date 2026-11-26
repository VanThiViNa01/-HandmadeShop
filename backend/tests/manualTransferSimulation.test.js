const test = require('node:test');
const assert = require('node:assert/strict');
const { submitTransferReport } = require('../src/services/ordinaryTransferReportService');

const simulationEnv = {
  MANUAL_TRANSFER_SIMULATION: '1',
  NODE_ENV: 'development',
  MANUAL_TRANSFER_SIMULATION_ENV: 'demo',
  MANUAL_TRANSFER_SIMULATION_DATABASE_NAME: 'handmade_shop_demo',
  DB_HOST: '127.0.0.1',
  MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID: '88',
};

function makePool({ orderPatch = {}, systemUser = { id: 88, role: 'customer', status: 'blocked' },
  runtimeDbName = 'handmade_shop_demo', failNotification = false } = {}) {
  const state = {
    order: { id: 10, user_id: 7, order_code: 'DH000010', custom_request_id: null, payment_method: 'bank_transfer',
      payment_status: 'pending', order_status: 'pending', cancel_request_status: 'none', subtotal: '200000.00',
      shipping_fee: '30000.00', total_amount: '230000.00', discount_amount: '0.00', ...orderPatch },
    payments: [{ id: 20, order_id: 10, payment_method: 'bank_transfer', amount: '230000.00', status: 'pending',
      paid_at: null, payment_stage: 'full', confirmation_key: null, confirmation_paid_before: null }],
    reports: [], notifications: [], systemUser, runtimeDbName, nextReportId: 1,
  };
  let transactionTail = Promise.resolve();
  const pool = { state, async getConnection() {
    let releaseLock; let snapshot;
    return {
      async beginTransaction() {
        const previous = transactionTail;
        transactionTail = new Promise(resolve => { releaseLock = resolve; });
        await previous;
        snapshot = structuredClone(state);
      },
      async commit() { releaseLock?.(); releaseLock = null; snapshot = null; },
      async rollback() { if (snapshot) Object.assign(state, snapshot); releaseLock?.(); releaseLock = null; snapshot = null; },
      release() { releaseLock?.(); releaseLock = null; },
      async execute(sql, params = []) { return execute(sql, params); },
    };
  } };

  async function execute(sql, params) {
    if (sql === 'SELECT DATABASE() AS database_name') return [[{ database_name: state.runtimeDbName }]];
    if (sql.includes('information_schema.TABLES')) {
      if (sql.includes("TABLE_NAME = 'ordinary_transfer_reports'")) return [[{ TABLE_NAME: 'ordinary_transfer_reports' }]];
      return [[{ TABLE_NAME: 'orders', ENGINE: 'InnoDB' }, { TABLE_NAME: 'payments', ENGINE: 'InnoDB' }]];
    }
    if (sql.includes("COLUMN_NAME = 'confirmation_key'")) return [[{ COLLATION_NAME: 'ascii_bin' }]];
    if (sql.includes('information_schema.COLUMNS')) {
      return [[
        { TABLE_NAME: 'payments', COLUMN_NAME: 'payment_stage', COLUMN_TYPE: "enum('deposit','balance','full')", IS_NULLABLE: 'YES' },
        { TABLE_NAME: 'payments', COLUMN_NAME: 'confirmation_key', COLUMN_TYPE: 'varchar(64)', IS_NULLABLE: 'YES' },
        { TABLE_NAME: 'payments', COLUMN_NAME: 'confirmed_by', COLUMN_TYPE: 'bigint(20)', IS_NULLABLE: 'YES' },
        { TABLE_NAME: 'payments', COLUMN_NAME: 'confirmation_paid_before', COLUMN_TYPE: 'decimal(12,2)', IS_NULLABLE: 'YES' },
        { TABLE_NAME: 'payments', COLUMN_NAME: 'amount', COLUMN_TYPE: 'decimal(12,2)', IS_NULLABLE: 'NO' },
        { TABLE_NAME: 'payments', COLUMN_NAME: 'paid_at', COLUMN_TYPE: 'datetime', IS_NULLABLE: 'YES' },
        { TABLE_NAME: 'orders', COLUMN_NAME: 'payment_status', COLUMN_TYPE: "enum('unpaid','pending','paid','deposit_paid')", IS_NULLABLE: 'NO' },
      ]];
    }
    if (sql.includes('information_schema.STATISTICS')) return [[
      { INDEX_NAME: 'uq_order_stage', NON_UNIQUE: 0, COLUMN_NAME: 'order_id', SEQ_IN_INDEX: 1 },
      { INDEX_NAME: 'uq_order_stage', NON_UNIQUE: 0, COLUMN_NAME: 'payment_stage', SEQ_IN_INDEX: 2 },
      { INDEX_NAME: 'uq_confirmation', NON_UNIQUE: 0, COLUMN_NAME: 'confirmation_key', SEQ_IN_INDEX: 1 },
    ]];
    if (sql.includes('FROM users WHERE id = ?')) return [[state.systemUser && String(state.systemUser.id) === String(params[0]) ? structuredClone(state.systemUser) : undefined].filter(Boolean)];
    if (sql.includes("FROM users WHERE role = 'admin'")) return [[{ id: 99 }]];
    if (sql.includes('FROM orders WHERE id = ? AND user_id = ?')) {
      return [[String(state.order.id) === String(params[0]) && String(state.order.user_id) === String(params[1]) ? structuredClone(state.order) : undefined].filter(Boolean)];
    }
    if (sql.includes('FROM orders WHERE id = ? LIMIT 1 FOR UPDATE')) return [[structuredClone(state.order)]];
    if (sql.includes('FROM payments WHERE confirmation_key = ?')) return [[...state.payments.filter(row => row.confirmation_key === params[0]).map(row => structuredClone(row))]];
    if (sql.includes('FROM payments WHERE order_id = ?')) return [[...state.payments.filter(row => String(row.order_id) === String(params[0])).map(row => structuredClone(row))]];
    if (sql.includes('SELECT id, status, reported_at, review_note FROM ordinary_transfer_reports')) {
      const matches = state.reports.filter(row => String(row.order_id) === String(params[0]) && String(row.payment_id) === String(params[1]));
      return [[matches.length ? structuredClone(matches.at(-1)) : undefined].filter(Boolean)];
    }
    if (sql.startsWith('INSERT INTO ordinary_transfer_reports')) {
      const [order_id, payment_id, customer_user_id, order_code_snapshot, amount_snapshot] = params;
      const row = { id: state.nextReportId++, order_id, payment_id, customer_user_id, order_code_snapshot, amount_snapshot,
        status: 'reported', reported_at: new Date('2026-11-25T00:00:00.000Z'), reviewed_by: null, reviewed_at: null, review_note: null };
      state.reports.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (sql.includes('SELECT id, reported_at FROM ordinary_transfer_reports WHERE id = ?')) {
      const row = state.reports.find(item => String(item.id) === String(params[0]));
      return [[row ? { id: row.id, reported_at: row.reported_at } : undefined].filter(Boolean)];
    }
    if (sql.includes("FROM ordinary_transfer_reports") && sql.includes("status = 'reported'")) {
      const [orderId, paymentId] = params;
      const row = [...state.reports].reverse().find(item => String(item.order_id) === String(orderId)
        && String(item.payment_id) === String(paymentId) && item.status === 'reported');
      return [[row ? { id: row.id } : undefined].filter(Boolean)];
    }
    if (sql.startsWith('UPDATE payments SET payment_stage')) {
      const [stage, confirmedBy, confirmationKey, paidBefore, id] = params;
      const payment = state.payments.find(row => String(row.id) === String(id));
      if (!payment || !['pending', 'unpaid'].includes(payment.status)) return [{ affectedRows: 0 }];
      Object.assign(payment, { payment_stage: stage, status: 'paid', paid_at: new Date(), confirmed_by: confirmedBy,
        confirmation_key: confirmationKey, confirmation_paid_before: paidBefore });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE orders SET payment_status = ?')) {
      state.order.payment_status = params[0]; return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("UPDATE orders SET order_status = 'confirmed'")) {
      state.order.order_status = 'confirmed'; return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("UPDATE ordinary_transfer_reports") && sql.includes("status = 'confirmed'")) {
      const [reviewedBy, reviewNote, id] = params;
      const report = state.reports.find(row => String(row.id) === String(id) && row.status === 'reported');
      if (!report) return [{ affectedRows: 0 }];
      Object.assign(report, { status: 'confirmed', reviewed_by: reviewedBy, reviewed_at: new Date(), review_note: reviewNote });
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('INSERT INTO notifications')) {
      if (failNotification) throw Object.assign(new Error('simulated notification SQL failure'), { code: 'TEST_NOTIFICATION_FAILURE' });
      const [recipient_user_id, type, title, message, target_url, dedupe_key] = params;
      if (!state.notifications.some(row => row.dedupe_key === dedupe_key)) state.notifications.push({ recipient_user_id, type, title, message, target_url, dedupe_key });
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }
  return pool;
}

test('any eligible customer bank transfer is atomically simulation-confirmed with a blocked system customer actor', async () => {
  const pool = makePool();
  const result = await submitTransferReport(pool, { orderId: 10, userId: 7 }, { env: simulationEnv });
  assert.equal(result.simulated, true);
  assert.equal(pool.state.order.payment_status, 'paid');
  assert.equal(pool.state.order.order_status, 'confirmed');
  assert.equal(pool.state.payments[0].status, 'paid');
  assert.equal(pool.state.payments[0].confirmed_by, 88);
  assert.match(pool.state.payments[0].confirmation_key, /^sim_[0-9a-f-]{36}$/);
  assert.equal(pool.state.reports[0].status, 'confirmed');
  assert.equal(pool.state.reports[0].reviewed_by, 88);
  assert.match(pool.state.reports[0].review_note, /^MANUAL_TRANSFER_SIMULATION:/);
  assert.equal(pool.state.notifications.length, 1);
  assert.match(pool.state.notifications[0].title, /mô phỏng/i);
  assert.match(pool.state.notifications[0].message, /không phải giao dịch ngân hàng đã đối soát/i);
});

test('simulation replay and concurrent duplicate reports do not confirm or notify twice', async () => {
  const pool = makePool();
  const results = await Promise.all(Array.from({ length: 4 }, () => submitTransferReport(pool, { orderId: 10, userId: 7 }, { env: simulationEnv })));
  assert.equal(pool.state.reports.length, 1);
  assert.equal(pool.state.notifications.length, 1);
  assert.equal(pool.state.payments.filter(payment => payment.status === 'paid').length, 1);
  assert.equal(results.filter(result => !result.replayed).length, 1);
  assert.equal(results.every(result => result.simulated), true);
});

test('simulation is off by default and outside the explicit development demo environment', async () => {
  for (const env of [{}, { ...simulationEnv, NODE_ENV: 'production' },
    { ...simulationEnv, MANUAL_TRANSFER_SIMULATION_ENV: '' }]) {
    const pool = makePool();
    const result = await submitTransferReport(pool, { orderId: 10, userId: 7 }, { env, notifyAdmin: async () => true });
    assert.equal(result.simulated, false);
    assert.equal(pool.state.order.payment_status, 'pending');
    assert.equal(pool.state.order.order_status, 'pending');
    assert.equal(pool.state.payments[0].status, 'pending');
    assert.equal(pool.state.reports[0].status, 'reported');
  }
});

test('simulation checks ownership, excludes COD/handmade/cancelled orders, and requires a blocked system actor', async () => {
  await assert.rejects(submitTransferReport(makePool(), { orderId: 10, userId: 8 }, { env: simulationEnv }), error => error.status === 404);
  for (const orderPatch of [{ payment_method: 'cod' }, { custom_request_id: 55 },
    { order_status: 'cancelled' }, { cancel_request_status: 'pending' }]) {
    const pool = makePool({ orderPatch });
    await assert.rejects(submitTransferReport(pool, { orderId: 10, userId: 7 }, { env: simulationEnv }), error => error.status === 409);
    assert.equal(pool.state.payments[0].status, 'pending');
    assert.equal(pool.state.reports.length, 0);
  }
  const unsafeActor = makePool({ systemUser: { id: 88, role: 'admin', status: 'active' } });
  await assert.rejects(submitTransferReport(unsafeActor, { orderId: 10, userId: 7 }, { env: simulationEnv }), error => error.status === 503);
  assert.equal(unsafeActor.state.payments[0].status, 'pending');
  assert.equal(unsafeActor.state.reports.length, 0);
});

test('simulation allows the explicitly selected local demo database and rejects a different runtime database', async () => {
  const demoDb = makePool({ runtimeDbName: 'handmade_shop' });
  const result = await submitTransferReport(demoDb, { orderId: 10, userId: 7 }, {
    env: { ...simulationEnv, MANUAL_TRANSFER_SIMULATION_DATABASE_NAME: 'handmade_shop' },
  });
  assert.equal(result.simulated, true);

  const mismatch = makePool({ runtimeDbName: 'another_database' });
  await assert.rejects(submitTransferReport(mismatch, { orderId: 10, userId: 7 }, { env: simulationEnv }), error => error.status === 503);
  assert.equal(mismatch.state.reports.length, 0);
  assert.equal(mismatch.state.payments[0].status, 'pending');
});

test('simulation refuses a remote database host', async () => {
  const pool = makePool();
  await assert.rejects(submitTransferReport(pool, { orderId: 10, userId: 7 }, {
    env: { ...simulationEnv, DB_HOST: 'db.example.invalid' },
  }), error => error.status === 503);
  assert.equal(pool.state.reports.length, 0);
  assert.equal(pool.state.payments[0].status, 'pending');
});

test('global demo mode does not need customer or order allowlist settings', async () => {
  const pool = makePool({ orderPatch: { user_id: 42, order_code: 'DH000042' } });
  const result = await submitTransferReport(pool, { orderId: 10, userId: 42 }, { env: simulationEnv });
  assert.equal(result.simulated, true);
  assert.equal(pool.state.payments[0].status, 'paid');
  assert.equal(pool.state.reports[0].customer_user_id, 42);
});

test('missing simulation actor config and notification failure roll back all payment/report writes', async () => {
  const missingActor = makePool();
  await assert.rejects(submitTransferReport(missingActor, { orderId: 10, userId: 7 }, {
    env: { ...simulationEnv, MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID: '' },
  }), error => error.status === 503);
  assert.equal(missingActor.state.reports.length, 0);
  assert.equal(missingActor.state.payments[0].status, 'pending');

  const missingDemoDatabase = makePool();
  await assert.rejects(submitTransferReport(missingDemoDatabase, { orderId: 10, userId: 7 }, {
    env: { ...simulationEnv, MANUAL_TRANSFER_SIMULATION_DATABASE_NAME: '' },
  }), error => error.status === 503);
  assert.equal(missingDemoDatabase.state.reports.length, 0);
  assert.equal(missingDemoDatabase.state.payments[0].status, 'pending');

  const failedNotification = makePool({ failNotification: true });
  await assert.rejects(submitTransferReport(failedNotification, { orderId: 10, userId: 7 }, { env: simulationEnv }), /simulated notification SQL failure/);
  assert.equal(failedNotification.state.reports.length, 0);
  assert.equal(failedNotification.state.payments[0].status, 'pending');
  assert.equal(failedNotification.state.order.payment_status, 'pending');
  assert.equal(failedNotification.state.notifications.length, 0);
});
