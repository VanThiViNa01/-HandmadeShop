'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..', 'migrations', 'prepared')
const migration = fs.readFileSync(path.join(root, '014_sepay_handmade_payment.sql'), 'utf8')
const rollback = fs.readFileSync(path.join(root, '014_sepay_handmade_payment.rollback.sql'), 'utf8')

test('prepared migration 014 changes only the Handmade confirmation enum and audit check', () => {
  assert.match(migration, /PREPARED ONLY/i)
  assert.match(migration, /ENUM\('manual','simulation','sepay'\) NOT NULL DEFAULT 'manual'/)
  assert.match(migration, /DROP CONSTRAINT chk_hdi_status_audit/)
  assert.match(migration, /confirmation_source = 'sepay'[\s\S]*confirmed_by IS NULL[\s\S]*order_id IS NOT NULL[\s\S]*payment_id IS NOT NULL/)
  assert.match(migration, /bank_transaction_code IS NOT NULL[\s\S]*confirmation_key IS NOT NULL[\s\S]*confirmed_at IS NOT NULL/)
  assert.doesNotMatch(migration, /\b(?:INSERT|UPDATE|DELETE|TRUNCATE|DROP TABLE)\b/i)
  assert.match(migration, /MariaDB DDL can implicitly commit/i)
  assert.match(migration, /intent_rows_before/)
  assert.match(migration, /intent_rows_after/)
  assert.match(migration, /PREPARE hdi_014_gate/)
})

test('rollback 014 explicitly blocks preserving records that use the SePay audit source', () => {
  assert.match(rollback, /PREPARED ROLLBACK ONLY/i)
  assert.match(rollback, /confirmation_source = 'sepay' AND status = 'confirmed'/)
  assert.match(rollback, /sepay_confirmed_rows = 0/)
  assert.match(rollback, /PREPARE hdi_014_rollback_gate/)
  assert.match(rollback, /ENUM\('manual','simulation'\) NOT NULL DEFAULT 'manual'/)
})
