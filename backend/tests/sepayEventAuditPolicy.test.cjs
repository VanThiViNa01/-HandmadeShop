'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { isNonBlockingNoCodeReview, summarizeSePayEventGroups } = require('../src/services/sepayEventAuditPolicy')

const noCodeReview = { transferType: 'in', processingStatus: 'needs_review', reviewStatus: 'open', reviewReason: 'INVALID_OR_MISSING_CODE', hasNoOrderCode: true, isUnlinked: true, count: 1 }

test('incoming no-code event remains unresolved for Admin but does not block unrelated Live payments', () => {
  assert.equal(isNonBlockingNoCodeReview(noCodeReview), true)
  assert.deepEqual(summarizeSePayEventGroups([noCodeReview]), { unresolvedCount: 1, blockingCount: 0, pendingNoCodeReviewCount: 1 })
})

test('unknown, linked, failed, or received no-code events remain blocking and are not auto-closed', () => {
  const cases = [
    { ...noCodeReview, processingStatus: 'received' },
    { ...noCodeReview, processingStatus: 'failed' },
    { ...noCodeReview, reviewReason: 'AMOUNT_MISMATCH' },
    { ...noCodeReview, isUnlinked: false },
    { ...noCodeReview, reviewStatus: 'resolved' },
  ]
  for (const row of cases) assert.equal(isNonBlockingNoCodeReview(row), false)
  assert.deepEqual(summarizeSePayEventGroups(cases), { unresolvedCount: 4, blockingCount: 4, pendingNoCodeReviewCount: 0 })
})

test('valid-code failures such as amount mismatch and COD payment-method mismatch stay blocking', () => {
  const groups = [
    { ...noCodeReview, hasNoOrderCode: false, reviewReason: 'AMOUNT_MISMATCH', count: 2 },
    { ...noCodeReview, hasNoOrderCode: false, reviewReason: 'PAYMENT_METHOD_MISMATCH', count: 1 },
  ]
  assert.deepEqual(summarizeSePayEventGroups(groups), { unresolvedCount: 3, blockingCount: 3, pendingNoCodeReviewCount: 0 })
})
