const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandmadeDepositIntentService } = require('../src/services/handmadeDepositIntentService');
const { paymentState } = require('../src/services/paymentService');

const requiredColumns = {
  handmade_deposit_intents: ['id','custom_request_id','quotation_id','customer_id','subtotal_snapshot','shipping_fee_snapshot','total_snapshot','deposit_amount',
    'recipient_name','recipient_phone','shipping_address','delivery_note','qr_reference','status','bank_transaction_code','confirmation_key','confirmed_at',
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

function makeDb({ failAt = null, intents = [], orders = [], payments = [], quoteRow = quote(), requestStatus = 'quotation_confirmed', coordinateReady = false } = {}) {
  const state = { requests: [{ id: '1', user_id: '7', status: requestStatus, title: 'Túi len', request_code: 'YC000001' }],
    quotes: [quoteRow], users: [{ id: '7', role: 'customer', status: 'active' }, { id: '9', role: 'admin', status: 'active' }], intents: structuredClone(intents),
    orders: structuredClone(orders), items: [], payments: structuredClone(payments), nextIntent: 1, nextOrder: 1, nextPayment: 1 };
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
    if (/SELECT id,role,status FROM users/i.test(sql)) return [[...target.users.filter(x => String(x.id) === String(values[0]))], []];
    if (/SELECT id,user_id,status,title,request_code FROM custom_requests/i.test(sql)) return [[...target.requests.filter(x => String(x.id) === String(values[0]) && String(x.user_id) === String(values[1]))], []];
    if (/SELECT id,custom_request_id,quotation_code,unit_price,quantity,shipping_fee,total_amount,status,confirmed_at\s+FROM quotations/i.test(sql)) return [[...target.quotes.filter(x => String(x.id) === String(values[0]) && String(x.custom_request_id) === String(values[1]))], []];
    if (/SELECT \* FROM handmade_deposit_intents\s+WHERE quotation_id/i.test(sql)) return [[...target.intents.filter(x => String(x.quotation_id) === String(values[0]) && x.status !== 'cancelled')], []];
    if (/SELECT \* FROM handmade_deposit_intents WHERE id/i.test(sql)) return [[...target.intents.filter(x => String(x.id) === String(values[0]))], []];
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
        confirmed_at: null, confirmed_by: null, order_id: null, payment_id: null });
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
      const [bank_transaction_code, confirmation_key, confirmed_by, order_id, payment_id, id] = values;
      if (target.intents.some(x => x.id !== String(id) && x.bank_transaction_code === bank_transaction_code)) throw Object.assign(new Error('duplicate bank transaction'), { code: 'ER_DUP_ENTRY' });
      const row = target.intents.find(x => x.id === String(id) && x.status === 'pending');
      if (!row) return [{ affectedRows: 0 }, []];
      Object.assign(row, { status: 'confirmed', bank_transaction_code, confirmation_key, confirmed_at: '2026-11-03 08:00:00', confirmed_by, order_id, payment_id });
      return [{ affectedRows: 1 }, []];
    }
    if (/UPDATE custom_requests SET status='converted_to_order'/i.test(sql)) {
      fail('request-update'); const row = target.requests.find(x => String(x.id) === String(values[0]) && x.status === 'quotation_confirmed');
      if (!row) return [{ affectedRows: 0 }, []]; row.status = 'converted_to_order'; return [{ affectedRows: 1 }, []];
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
const serviceFor = (db) => createHandmadeDepositIntentService({ pool: db.pool, env: readyEnv,
  newQrReference: () => 'HMDEP0123456789ABCDEF0123' });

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
  assert.equal(paymentState(db.state.orders[0], db.state.payments).paid, 20000000n);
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

test('disabled feature is fail-closed and legacy/ordinary order data is untouched', async () => {
  const db = makeDb(); const service = createHandmadeDepositIntentService({ pool: db.pool, env: {} });
  assert.equal(await service.schemaReady(), false);
  assert.equal(db.state.orders.length, 0); assert.equal(db.state.payments.length, 0);
  assert.equal(db.state.requests[0].status, 'quotation_confirmed');
});
