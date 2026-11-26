const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const migrationPath = path.join(__dirname, '../migrations/prepared/010_handmade_deposit_confirmation_source.sql')
const sql = fs.readFileSync(migrationPath, 'utf8')

test('prepared migration adds an explicit confirmation source defaulting existing records to manual', () => {
  assert.match(sql, /ADD COLUMN confirmation_source ENUM\('manual','simulation'\) NOT NULL DEFAULT 'manual'/i)
  assert.match(sql, /AFTER status/i)
  assert.doesNotMatch(sql, /\bUPDATE\b|\bINSERT\b|\bDELETE\b/i)
})

test('manual confirmations still require a bank reference and simulation confirmations allow NULL', () => {
  const check = sql.match(/ADD CONSTRAINT chk_hdi_status_audit CHECK \(([\s\S]*?)\n  \);/i)?.[1] || ''
  assert.match(check, /status = 'confirmed' AND confirmation_source = 'manual'[\s\S]*?bank_transaction_code IS NOT NULL/i)
  assert.match(check, /status = 'confirmed' AND confirmation_source = 'simulation'[\s\S]*?bank_transaction_code IS NULL/i)
  for (const column of ['confirmation_key', 'confirmed_at', 'confirmed_by', 'order_id', 'payment_id']) {
    assert.match(check, new RegExp(`${column} IS NOT NULL`, 'i'))
  }
})

test('migration preserves existing FK and unique-key definitions and has a target-schema preflight', () => {
  assert.match(sql, /DATABASE\(\) = 'handmade_shop'/i)
  for (const name of ['fk_hdi_request', 'fk_hdi_quotation', 'fk_hdi_customer', 'fk_hdi_confirming_admin', 'fk_hdi_order', 'fk_hdi_payment']) {
    assert.match(sql, new RegExp(name, 'i'))
  }
  for (const name of ['uq_hdi_bank_transaction', 'uq_hdi_confirmation_key', 'uq_hdi_order', 'uq_hdi_payment']) {
    assert.match(sql, new RegExp(name, 'i'))
  }
  assert.doesNotMatch(sql, /DROP\s+(?:FOREIGN\s+KEY|INDEX)|ADD\s+(?:FOREIGN\s+KEY|INDEX)/i)
  assert.equal((sql.match(/\bALTER\s+TABLE\b/gi) || []).length, 1)
})
