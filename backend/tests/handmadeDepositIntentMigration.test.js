const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { depositCents, decimal } = require('../src/services/paymentService');

const base = path.join(__dirname, '../migrations/prepared');
const migration = fs.readFileSync(path.join(base, '001_handmade_deposit_intents.sql'), 'utf8');
const rollback = fs.readFileSync(path.join(base, '001_handmade_deposit_intents.rollback.sql'), 'utf8');
const docs = fs.readFileSync(path.join(base, 'README.md'), 'utf8');
const futurePlan = fs.readFileSync(path.join(base, 'TEST_PLAN.md'), 'utf8');

test('prepared deposit migration contains the proposed immutable quote, delivery and audit snapshot', () => {
  for (const column of [
    'custom_request_id', 'quotation_id', 'customer_id', 'subtotal_snapshot',
    'shipping_fee_snapshot', 'total_snapshot', 'deposit_amount', 'recipient_name',
    'recipient_phone', 'shipping_address', 'delivery_note', 'qr_reference',
    'status', 'bank_transaction_code', 'confirmed_at', 'confirmed_by', 'order_id', 'payment_id',
  ]) assert.match(migration, new RegExp(`\\b${column}\\b`));
  assert.match(migration, /DECIMAL\(12,2\)/i);
  assert.match(migration, /deposit_amount > 0 AND deposit_amount <= subtotal_snapshot/i);
  assert.match(migration, /chk_hdi_status_audit CHECK/i);
  assert.match(migration, /status = 'confirmed' AND bank_transaction_code IS NOT NULL[\s\S]*order_id IS NOT NULL AND payment_id IS NOT NULL/i);
});

test('prepared migration gates live schema and adds uniqueness without altering existing payment/order data', () => {
  assert.match(migration, /preflight_handmade_deposit_intents/);
  assert.match(migration, /ENGINE = 'InnoDB'/);
  assert.match(migration, /uq_orders_custom_request/);
  assert.match(migration, /order_id,payment_stage/);
  assert.match(migration, /uq_hdi_active_quotation/);
  assert.match(migration, /uq_hdi_bank_transaction/);
  assert.match(migration, /uq_hdi_order/);
  assert.match(migration, /uq_hdi_payment/);
  assert.doesNotMatch(migration, /^\s*(INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|DROP TABLE|ALTER TABLE)\b/im);
  assert.doesNotMatch(migration, /ALTER TABLE\s+(payments|orders|custom_requests|quotations|design_samples|order_items)/i);
  assert.match(docs, /Not deployed\. Do not run/i);
});

test('confirmation-key preflight validates the verified index name, UNIQUE flag, and exact single-column order', () => {
  const indexPredicate = migration.indexOf("AND INDEX_NAME = 'uq_payments_confirmation_key'");
  assert.notEqual(indexPredicate, -1, 'preflight should recognize the index present in the verified schema');
  const start = migration.lastIndexOf('SELECT COUNT(*) INTO v_count FROM (', indexPredicate);
  const block = migration.slice(start, migration.indexOf('IF v_count = 0 THEN', indexPredicate));
  assert.match(block, /TABLE_NAME = 'payments'/);
  assert.match(block, /INDEX_NAME = 'uq_payments_confirmation_key'/);
  assert.match(block, /NON_UNIQUE = 0/);
  assert.match(block, /HAVING COUNT\(\*\) = 1/);
  assert.match(block, /MIN\(SEQ_IN_INDEX\) = 1/);
  assert.match(block, /GROUP_CONCAT\(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ','\) = 'confirmation_key'/);
  assert.doesNotMatch(block, /uq_payment_confirmation'/);
});

test('rollback refuses to drop any table containing intent/audit rows', () => {
  assert.match(rollback, /SELECT COUNT\(\*\) INTO v_count FROM handmade_deposit_intents/i);
  assert.match(rollback, /IF v_count <> 0 THEN[\s\S]*SIGNAL SQLSTATE '45000'/i);
  assert.match(rollback, /DROP TABLE handmade_deposit_intents/i);
});

test('existing deposit helper calculates 50 percent from merchandise subtotal only', () => {
  // shipping is deliberately not an argument to the existing helper.
  assert.equal(depositCents.length, 1);
  assert.equal(decimal(depositCents('400000.00')), '200000.00');
});

test('future workflow cases are explicitly marked as acceptance criteria, not passing behavior', () => {
  assert.match(futurePlan, /not implemented or run as workflow behavior/i);
  for (const phrase of ['Two concurrent admin confirmations', 'bank transaction code', 'Inject failure', 'ordinary orders']) {
    assert.ok(futurePlan.includes(phrase), `Missing future acceptance case: ${phrase}`);
  }
});
