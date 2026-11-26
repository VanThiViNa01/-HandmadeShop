const test = require('node:test');
const assert = require('node:assert/strict');
const { submitHandmadeBalanceTransfer } = require('../src/services/ordinaryTransferReportService');

const demoEnv = {
  NODE_ENV: 'development', MANUAL_TRANSFER_SIMULATION: '1', MANUAL_TRANSFER_SIMULATION_ENV: 'demo',
  MANUAL_TRANSFER_SIMULATION_DATABASE_NAME: 'handmade_shop', MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID: '32',
  DB_HOST: 'localhost',
};

function makePool({ orderPatch = {}, paymentsPatch, systemUser = { id: 32, role: 'customer', status: 'blocked' },
  runtimeDatabase = 'handmade_shop', ownerId = 4 } = {}) {
  const state = {
    order: { id: 63, user_id: ownerId, order_code: 'DH000063', custom_request_id: 37,
      payment_method: 'bank_transfer', payment_status: 'deposit_paid', order_status: 'shipping',
      cancel_request_status: 'none', subtotal: '90000.00', shipping_fee: '30000.00',
      total_amount: '120000.00', discount_amount: '0.00', ...orderPatch },
    payments: paymentsPatch || [{ id: 100, order_id: 63, payment_method: 'bank_transfer', amount: '45000.00',
      status: 'paid', payment_stage: 'deposit', paid_at: new Date('2026-11-20T10:00:00Z'), confirmed_by: 32,
      confirmation_key: 'deposit-key-00000001', confirmation_paid_before: '0.00' }],
    systemUser, runtimeDatabase, notifications: [], nextPaymentId: 101,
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
      async commit() { snapshot = null; releaseLock?.(); releaseLock = null; },
      async rollback() { if (snapshot) Object.assign(state, snapshot); snapshot = null; releaseLock?.(); releaseLock = null; },
      release() { releaseLock?.(); releaseLock = null; },
      async execute(sql, params = []) { return execute(sql, params); },
    };
  } };

  async function execute(sql, params) {
    if (sql === 'SELECT DATABASE() AS database_name') return [[{ database_name: state.runtimeDatabase }]];
    if (sql.includes('COLLATION_NAME')) return [[{ COLLATION_NAME: 'ascii_bin' }]];
    if (sql.includes('information_schema.COLUMNS')) return [[
      { TABLE_NAME: 'payments', COLUMN_NAME: 'payment_stage', COLUMN_TYPE: "enum('deposit','balance','full')", IS_NULLABLE: 'YES' },
      { TABLE_NAME: 'payments', COLUMN_NAME: 'confirmation_key', COLUMN_TYPE: 'varchar(64)', IS_NULLABLE: 'YES' },
      { TABLE_NAME: 'payments', COLUMN_NAME: 'confirmed_by', COLUMN_TYPE: 'bigint(20)', IS_NULLABLE: 'YES' },
      { TABLE_NAME: 'payments', COLUMN_NAME: 'confirmation_paid_before', COLUMN_TYPE: 'decimal(12,2)', IS_NULLABLE: 'YES' },
      { TABLE_NAME: 'payments', COLUMN_NAME: 'amount', COLUMN_TYPE: 'decimal(12,2)', IS_NULLABLE: 'NO' },
      { TABLE_NAME: 'payments', COLUMN_NAME: 'paid_at', COLUMN_TYPE: 'datetime', IS_NULLABLE: 'YES' },
      { TABLE_NAME: 'orders', COLUMN_NAME: 'payment_status', COLUMN_TYPE: "enum('unpaid','pending','paid','deposit_paid')", IS_NULLABLE: 'NO' },
    ]];
    if (sql.includes('information_schema.STATISTICS')) return [[
      { INDEX_NAME: 'uq_order_stage', NON_UNIQUE: 0, COLUMN_NAME: 'order_id', SEQ_IN_INDEX: 1 },
      { INDEX_NAME: 'uq_order_stage', NON_UNIQUE: 0, COLUMN_NAME: 'payment_stage', SEQ_IN_INDEX: 2 },
      { INDEX_NAME: 'uq_confirmation', NON_UNIQUE: 0, COLUMN_NAME: 'confirmation_key', SEQ_IN_INDEX: 1 },
    ]];
    if (sql.includes('information_schema.TABLES')) return [[
      { TABLE_NAME: 'orders', ENGINE: 'InnoDB' }, { TABLE_NAME: 'payments', ENGINE: 'InnoDB' },
    ]];
    if (sql.includes('FROM users WHERE id = ?')) return [[state.systemUser && String(state.systemUser.id) === String(params[0]) ? structuredClone(state.systemUser) : undefined].filter(Boolean)];
    if (sql.includes('FROM orders WHERE id = ? AND user_id = ?')) {
      return [[String(state.order.id) === String(params[0]) && String(state.order.user_id) === String(params[1]) ? structuredClone(state.order) : undefined].filter(Boolean)];
    }
    if (sql.includes('FROM orders WHERE id = ? LIMIT 1 FOR UPDATE')) return [[structuredClone(state.order)]];
    if (sql.includes('FROM payments WHERE confirmation_key = ?')) return [[...state.payments.filter(row => row.confirmation_key === params[0]).map(row => structuredClone(row))]];
    if (sql.includes('FROM payments WHERE order_id = ?')) return [[...state.payments.filter(row => String(row.order_id) === String(params[0])).map(row => structuredClone(row))]];
    if (sql.startsWith('INSERT INTO payments')) {
      const [order_id, payment_method, amount, payment_stage, confirmed_by, confirmation_key, confirmation_paid_before] = params;
      const row = { id: state.nextPaymentId++, order_id, payment_method, amount, payment_stage, confirmed_by,
        confirmation_key, confirmation_paid_before, status: 'paid', paid_at: new Date('2026-11-25T12:30:00Z') };
      state.payments.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE orders SET payment_status = ?')) {
      state.order.payment_status = params[0]; return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }
  return pool;
}

const noNotifications = { notifySimulation: async () => true, notifyCustomer: async () => true };

test('demo confirms only Handmade balance, totals 120000 and keeps shipping status', async () => {
  const pool = makePool(); const notifications = [];
  const result = await submitHandmadeBalanceTransfer(pool, { orderId: 63, userId: 4 }, {
    env: demoEnv,
    notifySimulation: async (_connection, event) => notifications.push({ audience: 'admin', ...event }),
    notifyCustomer: async (_connection, event) => notifications.push({ audience: 'customer', ...event }),
  });
  assert.equal(result.simulated, true);
  assert.equal(result.amount, '75000.00');
  assert.equal(result.deposit_amount, '45000.00');
  assert.equal(result.paid_amount, '120000.00');
  assert.equal(result.remaining_amount, '0.00');
  assert.equal(pool.state.order.payment_status, 'paid');
  assert.equal(pool.state.order.order_status, 'shipping');
  assert.equal(pool.state.payments.filter(payment => payment.payment_stage === 'deposit' && payment.status === 'paid').length, 1);
  const balance = pool.state.payments.find(payment => payment.payment_stage === 'balance');
  assert.equal(balance.amount, '75000.00');
  assert.equal(balance.confirmed_by, 32);
  assert.match(balance.confirmation_key, /^sim_[0-9a-f-]{36}$/);
  assert.equal(notifications.length, 2);
});

test('parallel retries confirm the balance once and return the same paid state', async () => {
  const pool = makePool();
  const results = await Promise.all(Array.from({ length: 4 }, () => submitHandmadeBalanceTransfer(pool,
    { orderId: 63, userId: 4 }, { env: demoEnv, ...noNotifications })));
  assert.equal(pool.state.payments.filter(payment => payment.payment_stage === 'balance').length, 1);
  assert.equal(pool.state.order.order_status, 'shipping');
  assert.equal(results.filter(result => !result.replayed).length, 1);
  assert.ok(results.every(result => result.paid_amount === '120000.00' && result.remaining_amount === '0.00'));
});

test('without demo mode leaves the balance unpaid for the existing Admin flow', async () => {
  const pool = makePool(); const adminEvents = [];
  const result = await submitHandmadeBalanceTransfer(pool, { orderId: 63, userId: 4 }, {
    env: { NODE_ENV: 'development', DB_HOST: 'localhost' }, notifyAdmin: async event => adminEvents.push(event),
  });
  assert.equal(result.simulated, false);
  assert.equal(pool.state.order.payment_status, 'deposit_paid');
  assert.equal(pool.state.order.order_status, 'shipping');
  assert.equal(pool.state.payments.some(payment => payment.payment_stage === 'balance'), false);
  assert.equal(adminEvents.length, 1);
});

test('ownership, non-Handmade, COD and cancellation checks fail without payment writes', async () => {
  await assert.rejects(submitHandmadeBalanceTransfer(makePool(), { orderId: 63, userId: 5 }, { env: demoEnv }), error => error.status === 404);
  for (const orderPatch of [{ custom_request_id: null }, { payment_method: 'cod' },
    { order_status: 'cancelled' }, { cancel_request_status: 'pending' }]) {
    const pool = makePool({ orderPatch });
    await assert.rejects(submitHandmadeBalanceTransfer(pool, { orderId: 63, userId: 4 }, { env: demoEnv }), error => error.status === 409);
    assert.equal(pool.state.payments.length, 1);
  }
});

test('failed transactional notification rolls the payment confirmation back', async () => {
  const pool = makePool();
  await assert.rejects(submitHandmadeBalanceTransfer(pool, { orderId: 63, userId: 4 }, {
    env: demoEnv, notifySimulation: async () => true, notifyCustomer: async () => { throw new Error('notification failure'); },
  }), /notification failure/);
  assert.equal(pool.state.order.payment_status, 'deposit_paid');
  assert.equal(pool.state.order.order_status, 'shipping');
  assert.equal(pool.state.payments.length, 1);
});
