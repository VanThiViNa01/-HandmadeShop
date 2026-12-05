const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandmadeDepositIntentService } = require('../src/services/handmadeDepositIntentService');
const { paymentState } = require('../src/services/paymentService');

const requiredColumns = {
  handmade_deposit_intents: ['id','custom_request_id','quotation_id','customer_id','subtotal_snapshot','shipping_fee_snapshot','total_snapshot','deposit_amount',
    'recipient_name','recipient_phone','shipping_address','delivery_note','qr_reference','status','confirmation_source','bank_transaction_code','confirmation_key','confirmed_at',
    'confirmed_by','order_id','payment_id','active_quotation_id'],
  custom_requests: ['id','user_id','status','title','request_code'],
  quotations: ['id','custom_request_id','quotation_code','unit_price','quantity','shipping_fee','total_amount','status','confirmed_at'],
  orders: ['id','user_id','custom_request_id','order_code','receiver_name','receiver_phone','shipping_address','subtotal','shipping_fee','total_amount',
    'payment_method','payment_status','order_status','note'],
  order_items: ['id','order_id','product_id','product_name','price','quantity','subtotal'],
  payments: ['id','order_id','payment_method','amount','status','payment_stage','paid_at','confirmed_by','confirmation_key','confirmation_paid_before'],
  users: ['id','role','status'],
};
const paymentColumns = [
  ['payments','payment_stage',"enum('deposit','balance','full')",'YES'],
  ['payments','confirmation_key','varchar(64)','YES'], ['payments','confirmed_by','bigint(20)','YES'],
  ['payments','confirmation_paid_before','decimal(12,2)','YES'], ['payments','amount','decimal(12,2)','NO'],
  ['payments','paid_at','datetime','YES'], ['orders','payment_status',"enum('unpaid','pending','deposit_paid','paid','failed')",'NO'],
];
const quote = (patch = {}) => ({ id: '12', custom_request_id: '1', quotation_code: 'Q-12', unit_price: '400000.00',
  quantity: 1, shipping_fee: '30000.00', total_amount: '430000.00', status: 'confirmed', confirmed_at: '2026-11-03 08:00:00', ...patch });

function makeDb({ failAt = null, intents = [], orders = [], payments = [], quoteRow = quote(), requestStatus = 'quotation_confirmed', coordinateReady = false, databaseName = 'handmade_shop', schemaSePay = false, sourceDefault = 'manual' } = {}) {
  const state = { requests: [{ id: '1', user_id: '7', status: requestStatus, title: 'Túi len', request_code: 'YC000001' }],
    quotes: [quoteRow], users: [{ id: '7', role: 'customer', status: 'active' }, { id: '9', role: 'admin', status: 'active' },
      { id: '32', role: 'customer', status: 'blocked' }], intents: structuredClone(intents),
    orders: structuredClone(orders), items: [], payments: structuredClone(payments), notifications: [], nextIntent: 1, nextOrder: 1, nextPayment: 1 };
  let transactionTail = Promise.resolve();
  const infoColumns = paymentColumns.map(([TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE]) => ({ TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE }));
  const infoIndexes = [
    { INDEX_NAME: 'uq_payments_stage', NON_UNIQUE: 0, COLUMN_NAME: 'order_id', SEQ_IN_INDEX: 1 },
    { INDEX_NAME: 'uq_payments_stage', NON_UNIQUE: 0, COLUMN_NAME: 'payment_stage', SEQ_IN_INDEX: 2 },
    { INDEX_NAME: 'uq_payments_confirmation_key', NON_UNIQUE: 0, COLUMN_NAME: 'confirmation_key', SEQ_IN_INDEX: 1 },
  ];
  const depositIndexes = ['qr_reference','active_quotation_id','bank_transaction_code','confirmation_key','order_id','payment_id']
    .map((COLUMN_NAME) => ({ INDEX_NAME: `uq_${COLUMN_NAME}`, TABLE_NAME: 'handmade_deposit_intents', NON_UNIQUE: 0, COLUMN_NAME, SEQ_IN_INDEX: 1 }));
  async function informationQuery(sql, values = []) {
    if (sql.includes('information_schema.COLUMNS') && sql.includes('COLUMN_NAME IN (?, ?)')) {
      const table = values[0]
      if (!coordinateReady) return [[], []]
      const names = table === 'addresses' ? ['latitude', 'longitude'] : ['shipping_latitude', 'shipping_longitude']
      return [names.map(COLUMN_NAME => ({ COLUMN_NAME, COLUMN_TYPE: 'decimal(10,7)', IS_NULLABLE: 'YES' })), []]
    }
    if (sql.includes('information_schema.COLUMNS') && sql.includes("IN ('orders','payments')")) return [infoColumns, []];
    if (sql.includes('information_schema.COLUMNS') && sql.includes("COLUMN_NAME = 'confirmation_source'")) return [[{ COLUMN_TYPE: schemaSePay ? "enum('manual','simulation','sepay')" : "enum('manual','simulation')", IS_NULLABLE: 'NO', COLUMN_DEFAULT: sourceDefault }], []];
    if (sql.includes('information_schema.CHECK_CONSTRAINTS') && sql.includes("CONSTRAINT_NAME = 'chk_hdi_status_audit'")) return [[{
      CHECK_CLAUSE: `((status = 'pending' AND confirmation_source = 'manual' AND bank_transaction_code IS NULL AND confirmation_key IS NULL AND confirmed_at IS NULL AND confirmed_by IS NULL AND order_id IS NULL AND payment_id IS NULL) OR (status = 'confirmed' AND confirmation_source = 'manual' AND bank_transaction_code IS NOT NULL AND confirmation_key IS NOT NULL AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND order_id IS NOT NULL AND payment_id IS NOT NULL) OR (status = 'confirmed' AND confirmation_source = 'simulation' AND bank_transaction_code IS NULL AND confirmation_key IS NOT NULL AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND order_id IS NOT NULL AND payment_id IS NOT NULL) ${schemaSePay ? "OR (status = 'confirmed' AND confirmation_source = 'sepay' AND bank_transaction_code IS NOT NULL AND confirmation_key IS NOT NULL AND confirmed_at IS NOT NULL AND confirmed_by IS NULL AND order_id IS NOT NULL AND payment_id IS NOT NULL)" : ''} OR (status = 'cancelled' AND confirmation_source = 'manual' AND bank_transaction_code IS NULL AND confirmation_key IS NULL AND confirmed_at IS NULL AND confirmed_by IS NULL AND order_id IS NULL AND payment_id IS NULL))`,
    }], []];
    if (sql.includes('information_schema.STATISTICS') && sql.includes("TABLE_NAME = 'payments'")) return [infoIndexes, []];
    if (sql.includes('information_schema.TABLES') && sql.includes("IN ('orders','payments')")) return [[{ TABLE_NAME: 'orders', ENGINE: 'InnoDB' }, { TABLE_NAME: 'payments', ENGINE: 'InnoDB' }], []];
    if (sql.includes('information_schema.COLUMNS') && sql.includes("TABLE_NAME IN ('handmade_deposit_intents'")) return [Object.entries(requiredColumns).flatMap(([TABLE_NAME, names]) => names.map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })), []), []];
    if (sql.includes('information_schema.TABLES') && sql.includes("IN ('handmade_deposit_intents','custom_requests','quotations','orders','order_items','payments','users')")) return [
      Object.keys(requiredColumns).map(TABLE_NAME => ({ TABLE_NAME, ENGINE: 'InnoDB' })), []];
    if (sql.includes('information_schema.STATISTICS') && sql.includes("TABLE_NAME IN ('handmade_deposit_intents','orders')")) return [
      [...depositIndexes, { INDEX_NAME: 'uq_orders_custom_request', TABLE_NAME: 'orders', NON_UNIQUE: 0, COLUMN_NAME: 'custom_request_id', SEQ_IN_INDEX: 1 }], []];
    if (sql.includes('information_schema.TABLE_CONSTRAINTS') && sql.includes("TABLE_NAME = 'handmade_deposit_intents'")) return [[
      'fk_hdi_request','fk_hdi_quotation','fk_hdi_customer','fk_hdi_confirming_admin','fk_hdi_order','fk_hdi_payment'].map(CONSTRAINT_NAME => ({ CONSTRAINT_NAME })), []];
    if (sql.includes('information_schema.COLUMNS') && sql.includes("COLUMN_NAME = 'confirmation_key'")) return [[{ COLLATION_NAME: 'ascii_bin' }], []];
    throw new Error(`Unexpected metadata query: ${sql}`);
  }
  async function executeState(target, sql, values = []) {
    if (/information_schema\./i.test(sql)) return informationQuery(sql, values);
    const fail = (point) => { if (failAt === point) throw new Error(`simulated ${point} failure`); };
    if (/SELECT DATABASE\(\) AS database_name/i.test(sql)) return [[{ database_name: databaseName }], []];
    if (/SELECT id FROM users WHERE role = 'admin' AND status = 'active'/i.test(sql)) return [[...target.users.filter(x => x.role === 'admin' && x.status === 'active').map(({ id }) => ({ id }))], []];
    if (/SELECT\s+id,\s*role,\s*status\s+FROM\s+users/i.test(sql)) return [[...target.users.filter(x => String(x.id) === String(values[0]))], []];
    if (/SELECT id,user_id,status,title,request_code FROM custom_requests/i.test(sql)) return [[...target.requests.filter(x => String(x.id) === String(values[0]) && String(x.user_id) === String(values[1]))], []];
    if (/SELECT id,custom_request_id,quotation_code,unit_price,quantity,shipping_fee,total_amount,status,confirmed_at\s+FROM quotations/i.test(sql)) return [[...target.quotes.filter(x => String(x.id) === String(values[0]) && String(x.custom_request_id) === String(values[1]))], []];
    if (/SELECT \* FROM handmade_deposit_intents WHERE custom_request_id=\? AND customer_id=\?/i.test(sql)) return [[...target.intents.filter(x => String(x.custom_request_id) === String(values[0]) && String(x.customer_id) === String(values[1]) && x.status !== 'cancelled')], []];
    if (/SELECT \* FROM handmade_deposit_intents\s+WHERE quotation_id/i.test(sql)) return [[...target.intents.filter(x => String(x.quotation_id) === String(values[0]) && x.status !== 'cancelled')], []];
    if (/SELECT \* FROM handmade_deposit_intents WHERE id/i.test(sql)) return [[...target.intents.filter(x => String(x.id) === String(values[0]))], []];
    if (/FROM orders WHERE id=\? AND custom_request_id=\? AND user_id=\?/i.test(sql)) return [[...target.orders.filter(x => String(x.id) === String(values[0]) && String(x.custom_request_id) === String(values[1]) && String(x.user_id) === String(values[2]))], []];
    if (/SELECT id,amount,status,payment_stage FROM payments WHERE id=\? AND order_id=\?/i.test(sql)) return [[...target.payments.filter(x => String(x.id) === String(values[0]) && String(x.order_id) === String(values[1]))], []];
    if (/SELECT (?:id|id,order_code) FROM orders WHERE custom_request_id/i.test(sql)) return [[...target.orders.filter(x => String(x.custom_request_id) === String(values[0]))], []];
    if (/INSERT INTO handmade_deposit_intents/i.test(sql)) {
      fail('intent');
      const [custom_request_id, quotation_id, customer_id, subtotal_snapshot, shipping_fee_snapshot, total_snapshot, deposit_amount,
        recipient_name, recipient_phone, shipping_address, delivery_note, qr_reference, shipping_latitude, shipping_longitude] = values;
      if (target.intents.some(x => x.qr_reference === qr_reference || (x.quotation_id === String(quotation_id) && x.status !== 'cancelled'))) {
        throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' });
      }
      const id = String(target.nextIntent++); target.intents.push({ id, custom_request_id: String(custom_request_id), quotation_id: String(quotation_id),
        customer_id: String(customer_id), subtotal_snapshot, shipping_fee_snapshot, total_snapshot, deposit_amount, recipient_name, recipient_phone,
        shipping_address, delivery_note, qr_reference, ...(coordinateReady ? { shipping_latitude, shipping_longitude } : {}), status: 'pending', bank_transaction_code: null, confirmation_key: null,
        confirmation_source: 'manual', confirmed_at: null, confirmed_by: null, order_id: null, payment_id: null });
      return [{ insertId: id, affectedRows: 1 }, []];
    }
    if (/SELECT \* FROM handmade_deposit_intents WHERE id=\?/i.test(sql)) return [[...target.intents.filter(x => String(x.id) === String(values[0]))], []];
    if (/INSERT INTO orders/i.test(sql)) {
      fail('order');
      const id = String(target.nextOrder++);
      target.orders.push({ id, user_id: values[0], custom_request_id: values[1], order_code: values[2], receiver_name: values[3],
        receiver_phone: values[4], shipping_address: values[5], subtotal: values[6], shipping_fee: values[7], total_amount: values[8],
        ...(coordinateReady ? { shipping_latitude: values[10], shipping_longitude: values[11] } : {}),
        payment_method: 'bank_transfer', payment_status: 'deposit_paid', order_status: 'confirmed', note: values[9] });
      return [{ insertId: id, affectedRows: 1 }, []];
    }
    if (/UPDATE orders SET order_code/i.test(sql)) { const row = target.orders.find(x => String(x.id) === String(values[1])); row.order_code = values[0]; return [{ affectedRows: 1 }, []]; }
    if (/INSERT INTO order_items/i.test(sql)) { target.items.push({ order_id: values[0], product_name: values[1], price: values[2], quantity: values[3], subtotal: values[4] }); return [{ insertId: target.items.length, affectedRows: 1 }, []]; }
    if (/INSERT INTO payments/i.test(sql)) {
      fail('payment');
      const [order_id, amount, confirmed_by, confirmation_key] = values;
      if (target.payments.some(x => x.confirmation_key === confirmation_key)) throw Object.assign(new Error('duplicate confirmation'), { code: 'ER_DUP_ENTRY' });
      const id = String(target.nextPayment++);
      target.payments.push({ id, order_id, payment_method: 'bank_transfer', amount, status: 'paid', payment_stage: 'deposit',
        paid_at: '2026-11-03 08:00:00', confirmed_by, confirmation_key, confirmation_paid_before: '0.00' });
      return [{ insertId: id, affectedRows: 1 }, []];
    }
    if (/UPDATE handmade_deposit_intents SET status='confirmed'/i.test(sql)) {
      fail('intent-confirm');
      const [confirmation_source, bank_transaction_code, confirmation_key, confirmed_by, order_id, payment_id, id] = values;
      if (target.intents.some(x => x.id !== String(id) && x.bank_transaction_code === bank_transaction_code)) throw Object.assign(new Error('duplicate bank transaction'), { code: 'ER_DUP_ENTRY' });
      const row = target.intents.find(x => x.id === String(id) && x.status === 'pending');
      if (!row) return [{ affectedRows: 0 }, []];
      Object.assign(row, { status: 'confirmed', confirmation_source, bank_transaction_code, confirmation_key, confirmed_at: '2026-11-03 08:00:00', confirmed_by, order_id, payment_id });
      return [{ affectedRows: 1 }, []];
    }
    if (/UPDATE custom_requests SET status='converted_to_order'/i.test(sql)) {
      fail('request-update'); const row = target.requests.find(x => String(x.id) === String(values[0]) && x.status === 'quotation_confirmed');
      if (!row) return [{ affectedRows: 0 }, []]; row.status = 'converted_to_order'; return [{ affectedRows: 1 }, []];
    }
    if (/INSERT INTO notifications/i.test(sql)) {
      fail('notification');
      const [, recipient_user_id, type, title, message, target_url, dedupe_key] = ['INSERT', ...values];
      if (!target.notifications.some(x => x.dedupe_key === dedupe_key)) target.notifications.push({ recipient_user_id, type, title, message, target_url, dedupe_key });
      return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected state query: ${sql}`);
  }
  const pool = {
    async execute(sql, values) { return executeState(state, sql, values); },
    async getConnection() {
      let working; let releaseLock;
      return {
        async execute(sql, values) { return executeState(working || state, sql, values); },
        async beginTransaction() {
          let release; const previous = transactionTail; transactionTail = new Promise(resolve => { release = resolve; });
          await previous; releaseLock = release; working = structuredClone(state);
        },
        async commit() { Object.assign(state, working); working = null; releaseLock?.(); releaseLock = null; },
        async rollback() { working = null; releaseLock?.(); releaseLock = null; },
        release() { releaseLock?.(); releaseLock = null; },
      };
    },
  };
  return { pool, state };
}

const delivery = { recipient_name: 'Khách thử', recipient_phone: '0900000000', shipping_address: 'Địa chỉ thử', delivery_note: '' };
const readyEnv = { HANDMADE_PREORDER_DEPOSIT_ENABLED: 'true' };
const demoEnv = { HANDMADE_PREORDER_DEPOSIT_ENABLED: 'true', NODE_ENV: 'development', MANUAL_TRANSFER_SIMULATION: '1',
  MANUAL_TRANSFER_SIMULATION_ENV: 'demo', MANUAL_TRANSFER_SIMULATION_DATABASE_NAME: 'handmade_shop',
  MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID: '32', DB_HOST: 'localhost' };
let simulationKey = 0;
const serviceFor = (db, env = readyEnv) => createHandmadeDepositIntentService({ pool: db.pool, env,
  newQrReference: () => 'HMDEP0123456789ABCDEF0123', newConfirmationKey: () => `sim-confirmation-${++simulationKey}` });

test('SePay schema readiness requires the exact 014 enum and a null-actor audit branch while legacy manual schema stays usable', async () => {
  const oldService = serviceFor(makeDb());
  assert.equal(await oldService.schemaReady(), true);
  assert.equal(await oldService.sepaySchemaReady(), false);
  const newService = serviceFor(makeDb({ schemaSePay: true }));
  assert.equal(await newService.schemaReady(), true);
  assert.equal(await newService.sepaySchemaReady(), true);
});

test('schema readiness normalizes MariaDB quoted string defaults but rejects null and unexpected defaults', async () => {
  for (const sourceDefault of ['manual', "'manual'"]) {
    const service = serviceFor(makeDb({ sourceDefault }));
    assert.equal(await service.schemaReady(), true, `expected ${JSON.stringify(sourceDefault)} to normalize to manual`);
  }
  for (const sourceDefault of [null, 'NULL', 'simulation', "'other'"]) {
    const service = serviceFor(makeDb({ sourceDefault }));
    assert.equal(await service.schemaReady(), false, `expected ${JSON.stringify(sourceDefault)} to fail closed`);
  }
});

test('creates a single pre-order intent with 50% of merchandise, excluding delivery', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const result = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  assert.equal(result.intent.deposit_amount, '200000.00');
  assert.equal(result.intent.total_snapshot, '430000.00');
  assert.equal(db.state.orders.length, 0);
  assert.equal(db.state.payments.length, 0);
});

test('does not create intent until the exact customer-owned quote is confirmed', async () => {
  for (const setup of [{ quoteRow: quote({ status: 'sent', confirmed_at: null }) }, { requestStatus: 'waiting_quotation' }]) {
    const db = makeDb(setup); const service = serviceFor(db);
    await assert.rejects(service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery }));
    assert.equal(db.state.intents.length, 0);
  }
  const db = makeDb(); const service = serviceFor(db);
  await assert.rejects(service.createOrGet({ requestId: '1', customerId: '8', quotationId: '12', body: delivery }), e => e.status === 403);
  await assert.rejects(service.createOrGet({ requestId: '1', customerId: '7', quotationId: '99', body: delivery }), e => e.status === 404);
});

test('admin confirmation rejects a wrong amount and leaves no order/payment', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  await assert.rejects(service.confirmAndCreateOrder({ intentId: intent.id, adminId: '9', amount: '199999.00',
    bankTransactionCode: 'BANK-001', confirmationKey: 'confirmation-key-0001' }), e => e.code === 'DEPOSIT_AMOUNT_MISMATCH');
  assert.equal(db.state.orders.length, 0); assert.equal(db.state.payments.length, 0); assert.equal(db.state.intents[0].status, 'pending');
});

test('changed confirmed quote snapshot cannot be used to confirm the earlier intent', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  db.state.quotes[0].unit_price = '410000.00'; db.state.quotes[0].total_amount = '440000.00';
  await assert.rejects(service.confirmAndCreateOrder({ intentId: intent.id, adminId: '9', amount: '200000.00',
    bankTransactionCode: 'BANK-001', confirmationKey: 'confirmation-key-0001' }), e => e.code === 'QUOTE_SNAPSHOT_MISMATCH');
  assert.equal(db.state.orders.length, 0); assert.equal(db.state.payments.length, 0); assert.equal(db.state.intents[0].status, 'pending');
});

test('confirmed deposit creates exactly one order, item and paid deposit receipt in transaction', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  const result = await service.confirmAndCreateOrder({ intentId: intent.id, adminId: '9', amount: '200000.00',
    bankTransactionCode: 'BANK-001', confirmationKey: 'confirmation-key-0001' });
  assert.equal(result.order.order_code, 'DH000001');
  assert.equal(result.order.order_status, 'confirmed', 'a newly deposited Handmade order starts at Chờ thực hiện');
  assert.equal(db.state.orders.length, 1); assert.equal(db.state.items.length, 1); assert.equal(db.state.payments.length, 1);
  assert.equal(db.state.orders[0].order_status, 'confirmed');
  assert.equal(db.state.requests[0].status, 'converted_to_order'); assert.equal(db.state.intents[0].status, 'confirmed');
  assert.equal(db.state.intents[0].confirmation_source, 'manual');
  assert.equal(paymentState(db.state.orders[0], db.state.payments).paid, 20000000n);
});

test('SePay deposit uses the existing order-creation transaction and audits actor as null', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  const connection = await db.pool.getConnection();
  await connection.beginTransaction();
  try {
    const result = await service.confirmSePayInTransaction({ connection, intentId: intent.id, amount: '200000.00',
      bankTransactionCode: '700099', confirmationKey: 'sp_sepay-deposit-key-0001' });
    await connection.commit();
    assert.equal(result.order.order_code, 'DH000001');
    assert.equal(db.state.orders.length, 1);
    assert.equal(db.state.payments.length, 1);
    assert.equal(db.state.payments[0].payment_stage, 'deposit');
    assert.equal(db.state.payments[0].status, 'paid');
    assert.equal(db.state.intents[0].confirmation_source, 'sepay');
    assert.equal(db.state.intents[0].confirmed_by, null);
    assert.equal(db.state.intents[0].bank_transaction_code, '700099');
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
});

test('SePay cannot confirm a canceled, stale-quote or wrong-amount deposit intent', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  const canceledDb = makeDb({ intents: [{ ...intent, status: 'cancelled' }] });
  const canceledService = serviceFor(canceledDb);
  const canceledConnection = await canceledDb.pool.getConnection(); await canceledConnection.beginTransaction();
  await assert.rejects(canceledService.confirmSePayInTransaction({ connection: canceledConnection, intentId: intent.id,
    amount: '200000.00', bankTransactionCode: '700100', confirmationKey: 'sp_sepay-deposit-key-0002' }), error => error.code === 'DEPOSIT_INTENT_INACTIVE');
  await canceledConnection.rollback(); canceledConnection.release();

  const changedDb = makeDb(); const changedService = serviceFor(changedDb);
  const { intent: changedIntent } = await changedService.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  changedDb.state.quotes[0].unit_price = '410000.00'; changedDb.state.quotes[0].total_amount = '440000.00';
  const changedConnection = await changedDb.pool.getConnection(); await changedConnection.beginTransaction();
  await assert.rejects(changedService.confirmSePayInTransaction({ connection: changedConnection, intentId: changedIntent.id,
    amount: '200000.00', bankTransactionCode: '700101', confirmationKey: 'sp_sepay-deposit-key-0003' }), error => error.code === 'QUOTE_SNAPSHOT_MISMATCH');
  await changedConnection.rollback(); changedConnection.release();
  assert.equal(changedDb.state.orders.length, 0);
  assert.equal(changedDb.state.payments.length, 0);
});

test('handmade deposit snapshots the same valid delivery pin onto intent and created order', async () => {
  const db = makeDb({ coordinateReady: true }); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12',
    body: { ...delivery, latitude: 16.02, longitude: 108.12 } });
  assert.equal(intent.shipping_latitude, 16.02);
  assert.equal(intent.shipping_longitude, 108.12);
  const result = await service.confirmAndCreateOrder({ intentId: intent.id, adminId: '9', amount: '200000.00',
    bankTransactionCode: 'BANK-PIN-001', confirmationKey: 'confirmation-pin-0001' });
  assert.equal(result.order.shipping_latitude, 16.02);
  assert.equal(result.order.shipping_longitude, 108.12);
  assert.equal(db.state.orders.length, 1);
  assert.equal(db.state.payments.length, 1);
});

test('coordinate input fails closed when intent/order coordinate columns are not deployed', async () => {
  const db = makeDb({ coordinateReady: false }); const service = serviceFor(db);
  await assert.rejects(service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12',
    body: { ...delivery, latitude: 16.02, longitude: 108.12 } }), error => error.code === 'DELIVERY_COORDINATE_SCHEMA_NOT_READY');
  assert.equal(db.state.intents.length, 0);
  assert.equal(db.state.orders.length, 0);
});

test('same confirmation replay is idempotent; changed payload is rejected', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  const payload = { intentId: intent.id, adminId: '9', amount: '200000.00', bankTransactionCode: 'BANK-001', confirmationKey: 'confirmation-key-0001' };
  await service.confirmAndCreateOrder(payload);
  assert.equal((await service.confirmAndCreateOrder(payload)).replayed, true);
  await assert.rejects(service.confirmAndCreateOrder({ ...payload, confirmationKey: 'confirmation-key-0002' }), e => e.code === 'CONFIRMATION_REPLAY_MISMATCH');
  assert.equal(db.state.orders.length, 1); assert.equal(db.state.payments.length, 1);
});

test('simultaneous admin confirmations create one order and one receipt', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  const confirm = (key) => service.confirmAndCreateOrder({ intentId: intent.id, adminId: '9', amount: '200000.00', bankTransactionCode: 'BANK-001', confirmationKey: key });
  const results = await Promise.allSettled([confirm('confirmation-key-0001'), confirm('confirmation-key-0002')]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(db.state.orders.length, 1); assert.equal(db.state.payments.length, 1);
});

test('SePay and Admin deposit confirmation race creates at most one order/payment', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  const sepay = (async () => {
    const connection = await db.pool.getConnection(); await connection.beginTransaction();
    try {
      const result = await service.confirmSePayInTransaction({ connection, intentId: intent.id, amount: '200000.00',
        bankTransactionCode: 'BANK-RACE-01', confirmationKey: 'sp_sepay-race-key-0001' });
      await connection.commit(); return result;
    } catch (error) { await connection.rollback(); return error; } finally { connection.release(); }
  })();
  const admin = service.confirmAndCreateOrder({ intentId: intent.id, adminId: '9', amount: '200000.00',
    bankTransactionCode: 'BANK-RACE-01', confirmationKey: 'admin-confirmation-race-01' }).catch(error => error);
  await Promise.all([sepay, admin]);
  assert.equal(db.state.orders.length, 1);
  assert.equal(db.state.payments.length, 1);
  assert.equal(db.state.requests[0].status, 'converted_to_order');
  assert.equal(db.state.intents[0].status, 'confirmed');
});

test('a bank transaction reference cannot confirm another deposit intent', async () => {
  const db = makeDb(); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  db.state.intents.push({ ...db.state.intents[0], id: '2', quotation_id: '13', bank_transaction_code: 'BANK-USED', status: 'confirmed' });
  await assert.rejects(service.confirmAndCreateOrder({ intentId: intent.id, adminId: '9', amount: '200000.00',
    bankTransactionCode: 'BANK-USED', confirmationKey: 'confirmation-key-0001' }));
  assert.equal(db.state.orders.length, 0); assert.equal(db.state.intents[0].status, 'pending');
});

test('injected failure rolls back order, item/payment state and intent transition', async () => {
  const db = makeDb({ failAt: 'payment' }); const service = serviceFor(db);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  await assert.rejects(service.confirmAndCreateOrder({ intentId: intent.id, adminId: '9', amount: '200000.00',
    bankTransactionCode: 'BANK-001', confirmationKey: 'confirmation-key-0001' }), /simulated payment failure/);
  assert.equal(db.state.orders.length, 0); assert.equal(db.state.items.length, 0); assert.equal(db.state.payments.length, 0);
  assert.equal(db.state.intents[0].status, 'pending'); assert.equal(db.state.requests[0].status, 'quotation_confirmed');
});

test('demo customer confirmation creates a deposit-only order and audits simulation without bank reference', async () => {
  const db = makeDb(); const service = serviceFor(db, demoEnv);
  const { intent } = await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  const result = await service.simulateAndCreateOrder({ requestId: '1', customerId: '7' });
  assert.equal(result.simulated, true);
  assert.equal(result.intent.confirmation_source, 'simulation');
  assert.equal(result.intent.bank_transaction_code, null);
  assert.equal(result.intent.confirmed_by, '32');
  assert.equal(result.intent.id, intent.id);
  assert.equal(result.order.payment_status, 'deposit_paid');
  assert.equal(result.order.deposit_amount, '200000.00');
  assert.equal(result.order.remaining_amount, '230000.00');
  assert.equal(db.state.payments.length, 1);
  assert.equal(db.state.payments[0].status, 'paid');
  assert.equal(db.state.payments[0].payment_stage, 'deposit');
  assert.equal(db.state.payments[0].amount, '200000.00');
  assert.equal(db.state.payments[0].confirmed_by, '32');
  assert.equal(db.state.orders[0].payment_status, 'deposit_paid');
  assert.equal(db.state.requests[0].status, 'converted_to_order');
  assert.equal(db.state.notifications.length, 3, 'one admin notification and two customer notifications commit with the order');
  assert.ok(db.state.notifications.some(x => x.type === 'handmade_deposit_simulated'));
  assert.ok(db.state.notifications.some(x => x.type === 'handmade_deposit_confirmed' && String(x.recipient_user_id) === '7'));
  assert.ok(db.state.notifications.some(x => x.type === 'handmade_order_created' && String(x.recipient_user_id) === '7'));
});

test('demo confirmation rejects non-owner, invalid request state and changed quote', async () => {
  const db = makeDb(); const service = serviceFor(db, demoEnv);
  await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  db.state.users.push({ id: '8', role: 'customer', status: 'active' });
  await assert.rejects(service.simulateAndCreateOrder({ requestId: '1', customerId: '8' }), error => error.status === 404);
  assert.equal(db.state.orders.length, 0);
  db.state.requests[0].status = 'cancelled';
  await assert.rejects(service.simulateAndCreateOrder({ requestId: '1', customerId: '7' }), error => error.code === 'INTENT_NOT_PENDING');
  db.state.requests[0].status = 'quotation_confirmed';
  db.state.quotes[0].unit_price = '410000.00'; db.state.quotes[0].total_amount = '440000.00';
  await assert.rejects(service.simulateAndCreateOrder({ requestId: '1', customerId: '7' }), error => error.code === 'QUOTE_SNAPSHOT_MISMATCH');
  assert.equal(db.state.orders.length, 0);
  assert.equal(db.state.payments.length, 0);
});

test('demo confirmation checks the configured database and blocked system customer account', async () => {
  const wrongDatabase = makeDb({ databaseName: 'handmade_sepay_test' }); const wrongDatabaseService = serviceFor(wrongDatabase, demoEnv);
  await wrongDatabaseService.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  await assert.rejects(wrongDatabaseService.simulateAndCreateOrder({ requestId: '1', customerId: '7' }));
  assert.equal(wrongDatabase.state.orders.length, 0);

  const db = makeDb(); db.state.users = db.state.users.filter(user => user.id !== '32'); const service = serviceFor(db, demoEnv);
  await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  await assert.rejects(service.simulateAndCreateOrder({ requestId: '1', customerId: '7' }));
  assert.equal(db.state.orders.length, 0);
});

test('repeated and concurrent demo confirmation is idempotent and creates only one deposit/order', async () => {
  const db = makeDb(); const service = serviceFor(db, demoEnv);
  await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  const results = await Promise.all([
    service.simulateAndCreateOrder({ requestId: '1', customerId: '7' }),
    service.simulateAndCreateOrder({ requestId: '1', customerId: '7' }),
  ]);
  assert.equal(results.filter(result => result.replayed).length, 1);
  assert.equal(db.state.orders.length, 1);
  assert.equal(db.state.payments.length, 1);
  assert.equal(db.state.notifications.length, 3);
});

test('demo notification failure rolls back the deposit, payment, order and request changes', async () => {
  const db = makeDb({ failAt: 'notification' }); const service = serviceFor(db, demoEnv);
  await service.createOrGet({ requestId: '1', customerId: '7', quotationId: '12', body: delivery });
  await assert.rejects(service.simulateAndCreateOrder({ requestId: '1', customerId: '7' }), /simulated notification failure/);
  assert.equal(db.state.intents[0].status, 'pending');
  assert.equal(db.state.intents[0].confirmation_source, 'manual');
  assert.equal(db.state.orders.length, 0);
  assert.equal(db.state.items.length, 0);
  assert.equal(db.state.payments.length, 0);
  assert.equal(db.state.notifications.length, 0);
  assert.equal(db.state.requests[0].status, 'quotation_confirmed');
});

test('disabled feature is fail-closed and legacy/ordinary order data is untouched', async () => {
  const db = makeDb(); const service = createHandmadeDepositIntentService({ pool: db.pool, env: {} });
  assert.equal(await service.schemaReady(), false);
  assert.equal(db.state.orders.length, 0); assert.equal(db.state.payments.length, 0);
  assert.equal(db.state.requests[0].status, 'quotation_confirmed');
});
