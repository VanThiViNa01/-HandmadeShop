'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { listUnresolvedSePayEvents, resolvePersonalTransfer } = require('../src/services/sepayEventReviewService')

function reviewDb(overrides = {}) {
  const calls = []
  const event = { id: 27, environment: 'live', transaction_id: '105675819', transfer_type: 'in', payment_code: null,
    processing_status: 'needs_review', review_status: 'open', review_reason: 'INVALID_OR_MISSING_CODE',
    payment_id: null, order_id_snapshot: null, order_code_snapshot: null, ...overrides }
  const connection = {
    async beginTransaction() { calls.push('begin') },
    async execute(sql, params) {
      calls.push({ sql, params })
      if (sql.includes('SELECT id, environment')) return [[event]]
      if (sql.includes('UPDATE payment_provider_events')) return [{ affectedRows: 1 }]
      throw new Error('unexpected query')
    },
    async commit() { calls.push('commit') },
    async rollback() { calls.push('rollback') },
    release() { calls.push('release') },
  }
  return { calls, db: { async getConnection() { return connection } } }
}

test('Admin event list exposes only review-safe fields and preserves unlinked events for investigation', async () => {
  let sql
  const row = { id: 27, transaction_id: '105675819', payment_code: null }
  const result = await listUnresolvedSePayEvents({ async execute(q) { sql = q; return [[row]] } })
  assert.deepEqual(result, [row])
  assert.match(sql, /transaction_id/)
  assert.match(sql, /review_reason/)
  assert.doesNotMatch(sql, /payload_sha256|review_note|secret|signature/i)
})

test('confirmed personal event is resolved with Admin audit and no order/payment write', async () => {
  const { db, calls } = reviewDb()
  const result = await resolvePersonalTransfer({ db, eventId: 27, transactionId: '105675819', adminId: 4,
    note: 'Chủ tài khoản xác nhận giao dịch cá nhân, không liên quan đến đơn hàng.' })
  assert.equal(result.reviewStatus, 'resolved')
  assert.equal(result.status, 'ignored')
  const update = calls.find((entry) => typeof entry === 'object' && entry.sql.includes('UPDATE payment_provider_events'))
  assert.ok(update)
  assert.match(update.sql, /reviewed_by = \?, reviewed_at = NOW\(3\), review_note = \?/)
  assert.doesNotMatch(update.sql, /UPDATE (orders|payments)/i)
  assert.ok(calls.includes('commit'))
})

test('event with wrong transaction, order/payment link, reason, or environment is rejected and rolled back', async () => {
  for (const override of [
    { transaction_id: 'wrong' },
    { payment_id: 8 },
    { order_code_snapshot: 'DH000008' },
    { review_reason: 'AMOUNT_MISMATCH' },
    { environment: 'sandbox' },
  ]) {
    const { db, calls } = reviewDb(override)
    await assert.rejects(resolvePersonalTransfer({ db, eventId: 27, transactionId: '105675819', adminId: 4,
      note: 'Chủ tài khoản xác nhận đây là giao dịch cá nhân.' }), { code: 'SEPAY_EVENT_NOT_ELIGIBLE_FOR_PERSONAL_RESOLUTION' })
    assert.ok(calls.includes('rollback'))
    assert.equal(calls.some((entry) => typeof entry === 'object' && entry.sql.includes('UPDATE payment_provider_events')), false)
  }
})
