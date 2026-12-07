'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMemoryRepository, handleSePayMockWebhook, makeSignedRequest } = require('./helpers/sepayWebhookMock')

const SECRET = 'fake-sepay-secret-for-unit-tests-only'
const NOW = 1_800_000_000
const ACCOUNT = '0123456789'
const baseOrder = (patch = {}) => ({
  id: 53, order_code: 'DH000053', custom_request_id: null,
  payment_method: 'bank_transfer', payment_status: 'pending', order_status: 'pending',
  cancel_request_status: 'none', total_amount: '230000.00', ...patch,
})
const basePayment = (patch = {}) => ({
  id: 200, order_id: 53, payment_method: 'bank_transfer', payment_stage: 'full',
  amount: '230000.00', status: 'pending', paid_at: null, confirmation_key: null, ...patch,
})
const basePayload = (patch = {}) => ({
  id: 12345, gateway: 'MBBank', transactionDate: '2026-11-21 10:00:00',
  accountNumber: ACCOUNT, code: 'DH000053', content: 'DH000053 thanh toan don hang',
  transferType: 'in', transferAmount: 230000, referenceCode: 'FTMOCK123', ...patch,
})
const request = (payload = basePayload(), patch = {}) => ({ ...makeSignedRequest(payload, SECRET, NOW), ...patch })
const send = (repository, payload = basePayload(), patch = {}) => {
  const req = request(payload, patch)
  return handleSePayMockWebhook({ ...req, secret: SECRET, nowSeconds: NOW, expectedAccountNumber: ACCOUNT, repository })
}
const repo = (orderPatch = {}, paymentPatch = {}) => createMemoryRepository({
  orders: [baseOrder(orderPatch)], payments: [basePayment(paymentPatch)],
})

test('accepts official raw-body HMAC format and exact valid pending ordinary transfer', async () => {
  const repository = repo()
  const result = await send(repository)
  assert.equal(result.authentication, 'passed')
  assert.equal(result.paymentOutcome, 'matched')
  assert.deepEqual(result.body, { success: true })
  assert.equal(repository.state.orders[0].payment_status, 'paid')
  assert.equal(repository.state.orders[0].order_status, 'confirmed')
  assert.equal(repository.state.payments[0].status, 'paid')
  assert.equal(repository.state.events.get('sepay:12345').status, 'matched')
})

test('treats SePay transaction id separately from an Admin confirmation_key', async () => {
  const repository = repo({}, { confirmation_key: '12345' })
  const result = await send(repository, basePayload({ id: 12345 }))
  assert.equal(result.paymentOutcome, 'matched')
  assert.equal(repository.state.payments[0].confirmation_key, '12345')
  assert.equal(repository.state.events.has('sepay:12345'), true)
})

test('rejects altered raw body, wrong HMAC, malformed HMAC and missing raw bytes before payment matching', async () => {
  const payload = basePayload()
  const signed = request(payload)
  const tampered = Buffer.from(signed.rawBody)
  tampered[tampered.length - 2] ^= 1
  const repository = repo()
  for (const candidate of [
    { ...signed, rawBody: tampered },
    { ...signed, headers: { ...signed.headers, 'x-sepay-signature': `sha256=${'0'.repeat(64)}` } },
    { ...signed, headers: { ...signed.headers, 'x-sepay-signature': 'not-a-signature' } },
    { ...signed, rawBody: JSON.parse(signed.rawBody.toString('utf8')) },
  ]) {
    const result = await handleSePayMockWebhook({ ...candidate, secret: SECRET, nowSeconds: NOW, expectedAccountNumber: ACCOUNT, repository })
    assert.equal(result.authentication, 'failed')
    assert.equal(repository.state.payments[0].status, 'pending')
  }
  assert.equal(repository.state.events.size, 0)
})

test('rejects timestamps outside the documented five-minute window and malformed timestamp', async () => {
  const repository = repo()
  const tooOld = request(basePayload(), { headers: {} })
  const oldSigned = makeSignedRequest(basePayload(), SECRET, NOW - 301)
  const expired = await handleSePayMockWebhook({ ...oldSigned, secret: SECRET, nowSeconds: NOW, expectedAccountNumber: ACCOUNT, repository })
  assert.equal(expired.errorCode, 'TIMESTAMP_OUT_OF_RANGE')
  const malformed = await handleSePayMockWebhook({ ...tooOld, headers: { ...tooOld.headers, 'x-sepay-timestamp': 'now' }, secret: SECRET, nowSeconds: NOW, expectedAccountNumber: ACCOUNT, repository })
  assert.equal(malformed.errorCode, 'INVALID_TIMESTAMP')
  assert.equal(repository.state.events.size, 0)
})

test('rejects invalid JSON and invalid payload field types', async () => {
  const repository = repo()
  const rawBody = Buffer.from('{bad json', 'utf8')
  const signature = require('node:crypto').createHmac('sha256', SECRET).update(Buffer.concat([Buffer.from(`${NOW}.`), rawBody])).digest('hex')
  const invalidJson = await handleSePayMockWebhook({ headers: { 'x-sepay-timestamp': String(NOW), 'x-sepay-signature': `sha256=${signature}` }, rawBody, secret: SECRET, nowSeconds: NOW, expectedAccountNumber: ACCOUNT, repository })
  assert.equal(invalidJson.errorCode, 'INVALID_JSON')
  const badAmount = await send(repository, basePayload({ transferAmount: '230000' }))
  assert.equal(badAmount.errorCode, 'INVALID_TRANSFER_AMOUNT')
  assert.equal(repository.state.payments[0].status, 'pending')
})

test('uses exact account, incoming direction, DH payment code and amount checks; never matches by amount alone', async () => {
  const cases = [
    [basePayload({ accountNumber: '9999999999' }), 'ACCOUNT_MISMATCH'],
    [basePayload({ transferType: 'out' }), 'ignored_outgoing'],
    [basePayload({ transferType: 'other' }), 'INVALID_TRANSFER_TYPE'],
    [basePayload({ code: null }), 'INVALID_OR_MISSING_CODE'],
    [basePayload({ code: 'DH000054' }), 'ORDER_NOT_FOUND'],
    [basePayload({ code: 'DH000053x' }), 'INVALID_OR_MISSING_CODE'],
    [basePayload({ transferAmount: 229999 }), 'AMOUNT_MISMATCH'],
    [basePayload({ transferAmount: 230001 }), 'AMOUNT_MISMATCH'],
  ]
  for (const [payload, expected] of cases) {
    const repository = repo()
    const result = await send(repository, payload)
    assert.equal(result.paymentOutcome === 'not_processed' ? result.errorCode : result.paymentOutcome === 'needs_review' ? result.reason : result.paymentOutcome, expected)
    assert.equal(repository.state.payments[0].status, 'pending')
  }
})

test('does not auto-confirm already-paid, cancelled, COD or handmade orders', async () => {
  const cases = [
    [repo({}, { status: 'paid', paid_at: 'already-paid' }), 'PAYMENT_ALREADY_PAID'],
    [repo({ order_status: 'cancelled' }), 'ORDER_CANCELLED_OR_CANCEL_PENDING'],
    [repo({ payment_method: 'cod' }, { payment_method: 'cod' }), 'NOT_BANK_TRANSFER'],
    [repo({ custom_request_id: 77 }), 'HANDMADE_NOT_IN_PHASE_ONE'],
    [repo({ cancel_request_status: 'pending' }), 'ORDER_CANCELLED_OR_CANCEL_PENDING'],
  ]
  let nextId = 20001
  for (const [repository, expected] of cases) {
    const result = await send(repository, basePayload({ id: nextId++ }))
    assert.equal(result.paymentOutcome, 'needs_review')
    assert.equal(result.reason, expected)
    assert.equal(repository.state.payments[0].status, repository.state.payments[0].status === 'paid' ? 'paid' : 'pending')
    assert.notEqual(repository.state.orders[0].payment_status, 'paid')
  }
})

test('requires exactly one order and one pending full payment for the matched code', async () => {
  const ambiguous = createMemoryRepository({ orders: [baseOrder(), baseOrder({ id: 54 })], payments: [basePayment()] })
  const ambiguousResult = await send(ambiguous)
  assert.equal(ambiguousResult.reason, 'AMBIGUOUS_ORDER_CODE')
  const twoPayments = createMemoryRepository({ orders: [baseOrder()], payments: [basePayment(), basePayment({ id: 201 })] })
  const multipleResult = await send(twoPayments)
  assert.equal(multipleResult.reason, 'PAYMENT_NOT_UNIQUE')
  const wrongStage = repo({}, { payment_stage: 'deposit' })
  const stageResult = await send(wrongStage)
  assert.equal(stageResult.reason, 'PAYMENT_SCOPE_NOT_FULL')
})

test('deduplicates repeated provider transaction IDs without a second payment mutation', async () => {
  const repository = repo()
  const first = await send(repository)
  const replay = await send(repository)
  assert.equal(first.paymentOutcome, 'matched')
  assert.equal(replay.paymentOutcome, 'duplicate')
  assert.equal(repository.state.events.size, 1)
  assert.equal(repository.state.payments[0].status, 'paid')
})

test('concurrent duplicate and distinct transactions cannot pay one receipt twice', async () => {
  const duplicateRepo = repo()
  const duplicateResults = await Promise.all([send(duplicateRepo), send(duplicateRepo), send(duplicateRepo)])
  assert.equal(duplicateResults.filter((item) => item.paymentOutcome === 'matched').length, 1)
  assert.equal(duplicateResults.filter((item) => item.paymentOutcome === 'duplicate').length, 2)

  const distinctRepo = repo()
  const distinctResults = await Promise.all([
    send(distinctRepo, basePayload({ id: 12345 })),
    send(distinctRepo, basePayload({ id: 12346, referenceCode: 'FTMOCK456' })),
  ])
  assert.equal(distinctResults.filter((item) => item.paymentOutcome === 'matched').length, 1)
  assert.equal(distinctResults.filter((item) => item.paymentOutcome === 'needs_review').length, 1)
  assert.equal(distinctRepo.state.payments.filter((item) => item.status === 'paid').length, 1)
})

test('acknowledges a safely stored unmatched event without claiming payment success', async () => {
  const repository = repo()
  const result = await send(repository, basePayload({ code: 'DH999999' }))
  assert.equal(result.httpStatus, 200)
  assert.deepEqual(result.body, { success: true })
  assert.equal(result.paymentOutcome, 'needs_review')
  assert.equal(repository.state.events.get('sepay:12345').status, 'needs_review')
  assert.equal(repository.state.payments[0].status, 'pending')
})

test('Handmade balance transfer matches only the bank-transfer balance after a paid deposit', async () => {
  const order = { ...baseOrder({ custom_request_id: 77, payment_method: 'bank_transfer', payment_status: 'deposit_paid',
    order_status: 'processing', subtotal: '250000.00', shipping_fee: '30000.00', total_amount: '280000.00' }) }
  const payments = [
    { ...basePayment({ id: 301, payment_stage: 'deposit', amount: '125000.00', status: 'paid', paid_at: 'deposit-paid' }) },
    { ...basePayment({ id: 302, payment_stage: 'balance', amount: '155000.00', status: 'pending' }) },
  ]
  const repository = createMemoryRepository({ orders: [order], payments, allowHandmadeBalance: true })
  const first = await send(repository, basePayload({ code: 'DH000053', transferAmount: 155000 }))
  assert.equal(first.paymentOutcome, 'matched')
  assert.equal(repository.state.orders[0].payment_status, 'paid')
  assert.equal(repository.state.payments.filter((payment) => payment.status === 'paid').length, 2)
  assert.equal(repository.state.events.get('sepay:12345').paymentId, 302)
  const replay = await send(repository, basePayload({ code: 'DH000053', transferAmount: 155000 }))
  assert.equal(replay.paymentOutcome, 'duplicate')
})

test('late transfer after Handmade balance switches to COD needs review without payment mutation', async () => {
  const order = baseOrder({ custom_request_id: 77, payment_method: 'bank_transfer', payment_status: 'deposit_paid',
    order_status: 'processing', subtotal: '250000.00', shipping_fee: '30000.00', total_amount: '280000.00' })
  const payments = [
    basePayment({ id: 301, payment_stage: 'deposit', amount: '125000.00', status: 'paid', paid_at: 'deposit-paid' }),
    basePayment({ id: 302, payment_stage: 'balance', payment_method: 'cod', amount: '155000.00', status: 'unpaid' }),
  ]
  const repository = createMemoryRepository({ orders: [order], payments, allowHandmadeBalance: true })
  const beforePayments = structuredClone(repository.state.payments)
  const result = await send(repository, basePayload({ code: 'DH000053', transferAmount: 155000 }))
  assert.equal(result.paymentOutcome, 'needs_review')
  assert.equal(result.reason, 'PAYMENT_METHOD_MISMATCH')
  assert.deepEqual(repository.state.payments, beforePayments)
  assert.equal(repository.state.orders[0].payment_status, 'deposit_paid')
  assert.equal(repository.state.events.get('sepay:12345').status, 'needs_review')
})

test('Handmade balance rejects wrong amount, cancellation, and unconfirmed deposit', async () => {
  const baseHandmade = baseOrder({ custom_request_id: 77, payment_method: 'bank_transfer', payment_status: 'deposit_paid',
    order_status: 'processing', subtotal: '250000.00', shipping_fee: '30000.00', total_amount: '280000.00' })
  const makeRepo = (orderPatch = {}, depositPatch = {}) => createMemoryRepository({ allowHandmadeBalance: true,
    orders: [baseOrder({ ...baseHandmade, ...orderPatch })], payments: [
      basePayment({ id: 301, payment_stage: 'deposit', amount: '125000.00', status: 'paid', paid_at: 'deposit-paid', ...depositPatch }),
      basePayment({ id: 302, payment_stage: 'balance', amount: '155000.00' }),
    ] })
  for (const [repository, amount, reason] of [
    [makeRepo(), 154999, 'AMOUNT_MISMATCH'],
    [makeRepo({ cancel_request_status: 'pending' }), 155000, 'ORDER_CANCELLED_OR_CANCEL_PENDING'],
    [makeRepo({}, { status: 'pending', paid_at: null }), 155000, 'HANDMADE_BALANCE_NOT_DUE'],
  ]) {
    const result = await send(repository, basePayload({ code: 'DH000053', transferAmount: amount }))
    assert.equal(result.paymentOutcome, 'needs_review')
    assert.equal(result.reason, reason)
    assert.equal(repository.state.payments[1].status, 'pending')
  }
})
