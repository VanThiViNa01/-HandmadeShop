const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const migrationPath = path.join(__dirname, '../migrations/test/006_legacy_combined_offer_link.sql')
const migration = fs.readFileSync(migrationPath, 'utf8')
const statements = migration.replace(/^\s*--.*$/gm, '')

test('legacy link migration is minimal and preserves existing rows as unlinked', () => {
  assert.match(migration, /ADD COLUMN design_sample_id BIGINT\(20\) NULL DEFAULT NULL/)
  assert.match(migration, /UNIQUE KEY uq_legacy_sample_scope \(id, custom_request_id\)/)
  assert.match(migration, /UNIQUE KEY uq_legacy_quote_sample_scope \(design_sample_id, custom_request_id\)/)
  assert.match(migration, /FOREIGN KEY \(design_sample_id, custom_request_id\)\s+REFERENCES design_samples \(id, custom_request_id\)/)
  assert.match(migration, /ON DELETE RESTRICT/)
  assert.doesNotMatch(statements, /^\s*(INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/im)
  assert.doesNotMatch(statements, /ALTER TABLE (payments|orders|users|custom_requests)/i)
})

test('legacy rows are not assigned invented sample links and duration stays in quotation note', () => {
  assert.match(migration, /existing quotation is linked to an inferred sample/i)
  assert.match(migration, /Completion days are stored as an explicit line in quotations\.note/i)
  assert.doesNotMatch(migration, /completion_days/i)
})
