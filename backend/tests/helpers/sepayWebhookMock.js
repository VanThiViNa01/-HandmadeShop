'use strict'

// Test-only SePay protocol and payment-matching model. This module never imports
// the application, database pool, dotenv, or production payment services.
const crypto = require('node:crypto')

const SEPAY_CLOCK_TOLERANCE_SECONDS = 300

function webhookError(httpStatus, code) {
  return Object.assign(new Error(code), { httpStatus, code })
}

function readHeader(headers, wanted) {
  const entry = Object.entries(headers || {}).find(([name]) => name.toLowerCase() === wanted.toLowerCase())
  return entry ? String(entry[1]) : ''
}

function authenticateRawWebhook({ headers, rawBody, secret, nowSeconds, toleranceSeconds = SEPAY_CLOCK_TOLERANCE_SECONDS }) {
  if (!Buffer.isBuffer(rawBody)) throw webhookError(400, 'RAW_BODY_REQUIRED')
  if (typeof secret !== 'string' || secret.length < 16) throw webhookError(500, 'TEST_SECRET_NOT_CONFIGURED')

  const timestamp = readHeader(headers, 'x-sepay-timestamp')
  const signature = readHeader(headers, 'x-sepay-signature')
  if (!/^\d{10}$/.test(timestamp)) throw webhookError(401, 'INVALID_TIMESTAMP')
  const seconds = Number(timestamp)
  if (!Number.isSafeInteger(nowSeconds) || Math.abs(nowSeconds - seconds) > toleranceSeconds) {
    throw webhookError(401, 'TIMESTAMP_OUT_OF_RANGE')
  }

  const match = /^sha256=([a-f0-9]{64})$/i.exec(signature)
  if (!match) throw webhookError(401, 'INVALID_SIGNATURE_FORMAT')
  const signedBytes = Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody])
  const expected = crypto.createHmac('sha256', secret).update(signedBytes).digest()
  const received = Buffer.from(match[1], 'hex')
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
    throw webhookError(401, 'INVALID_SIGNATURE')
  }

  let payload
  try {
    payload = JSON.parse(rawBody.toString('utf8'))
  } catch {
    throw webhookError(400, 'INVALID_JSON')
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw webhookError(400, 'INVALID_PAYLOAD')
  return payload
}

function validatePayload(payload) {
  const id = payload.id
  const validId = (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0)
    || (typeof id === 'string' && /^\d{1,20}$/.test(id))
  if (!validId) throw webhookError(400, 'INVALID_TRANSACTION_ID')
  if (typeof payload.accountNumber !== 'string' || !payload.accountNumber.trim()) throw webhookError(400, 'INVALID_ACCOUNT_NUMBER')
  if (!['in', 'out'].includes(payload.transferType)) throw webhookError(400, 'INVALID_TRANSFER_TYPE')
  if (typeof payload.transferAmount !== 'number' || !Number.isSafeInteger(payload.transferAmount) || payload.transferAmount <= 0) {
    throw webhookError(400, 'INVALID_TRANSFER_AMOUNT')
  }
  if (payload.code != null && typeof payload.code !== 'string') throw webhookError(400, 'INVALID_PAYMENT_CODE')
  return { ...payload, id: String(id), accountNumber: payload.accountNumber.trim() }
}

function toCents(value) {
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(value))
  if (!match) return null
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'))
}

function createMemoryRepository({ orders = [], payments = [], allowHandmadeBalance = false } = {}) {
  const state = {
    orders: structuredClone(orders),
    payments: structuredClone(payments),
    events: new Map(),
  }
  const paymentTails = new Map()
  return {
    state,
    allowHandmadeBalance,
    claimEvent(provider, transactionId) {
      const key = `${provider}:${transactionId}`
      if (state.events.has(key)) return false
      state.events.set(key, { provider, transactionId, status: 'received', paymentId: null, orderId: null })
      return true
    },
    findOrdersByCode(code) {
      return state.orders.filter((order) => order.order_code === code)
    },
    paymentsForOrder(orderId) {
      return state.payments.filter((payment) => String(payment.order_id) === String(orderId))
    },
    async withPaymentLock(paymentId, callback) {
      const key = String(paymentId)
      const prior = paymentTails.get(key) || Promise.resolve()
      let release
      const next = new Promise((resolve) => { release = resolve })
      paymentTails.set(key, next)
      await prior
      try { return await callback() } finally {
        release()
        if (paymentTails.get(key) === next) paymentTails.delete(key)
      }
    },
    setEvent(provider, transactionId, patch) {
      const event = state.events.get(`${provider}:${transactionId}`)
      if (event) Object.assign(event, patch)
    },
  }
}

async function handleSePayMockWebhook({ headers, rawBody, secret, nowSeconds, expectedAccountNumber, repository }) {
  let payload
  try {
    payload = validatePayload(authenticateRawWebhook({ headers, rawBody, secret, nowSeconds }))
  } catch (error) {
    return { httpStatus: error.httpStatus || 400, body: { success: false }, authentication: 'failed', paymentOutcome: 'not_processed', errorCode: error.code || 'INVALID_REQUEST' }
  }

  if (payload.transferType === 'out') {
    return { httpStatus: 200, body: { success: true }, authentication: 'passed', paymentOutcome: 'ignored_outgoing' }
  }
  if (!repository || typeof repository.claimEvent !== 'function') {
    return { httpStatus: 503, body: { success: false }, authentication: 'passed', paymentOutcome: 'not_processed', errorCode: 'MOCK_REPOSITORY_UNAVAILABLE' }
  }

  const provider = 'sepay'
  if (!repository.claimEvent(provider, payload.id)) {
    return { httpStatus: 200, body: { success: true }, authentication: 'passed', paymentOutcome: 'duplicate' }
  }
  const mark = (status, extra = {}) => repository.setEvent(provider, payload.id, { status, ...extra })
  const needsReview = (reason) => {
    mark('needs_review', { reason })
    return { httpStatus: 200, body: { success: true }, authentication: 'passed', paymentOutcome: 'needs_review', reason }
  }

  if (!expectedAccountNumber || payload.accountNumber !== expectedAccountNumber) return needsReview('ACCOUNT_MISMATCH')
  // SePay's current order code format is DH + at least six digits. Match the
  // entire code exactly; never search by amount or fuzzy content substring.
  if (typeof payload.code !== 'string' || !/^DH\d{6,30}$/.test(payload.code)) return needsReview('INVALID_OR_MISSING_CODE')
  const matches = repository.findOrdersByCode(payload.code)
  if (matches.length !== 1) return needsReview(matches.length ? 'AMBIGUOUS_ORDER_CODE' : 'ORDER_NOT_FOUND')
  const order = matches[0]
  const isHandmade = order.custom_request_id != null
  if (isHandmade && repository.allowHandmadeBalance !== true) return needsReview('HANDMADE_NOT_IN_PHASE_ONE')
  if (order.payment_method !== 'bank_transfer') return needsReview('NOT_BANK_TRANSFER')
  if (['cancelled', 'canceled', 'completed'].includes(order.order_status) || order.cancel_request_status === 'pending') return needsReview('ORDER_CANCELLED_OR_CANCEL_PENDING')
  if (isHandmade) {
    if (!['confirmed', 'processing', 'ready', 'shipping'].includes(order.order_status) || order.payment_status !== 'deposit_paid') return needsReview('HANDMADE_BALANCE_NOT_DUE')
  } else if (order.order_status !== 'pending' || !['pending', 'unpaid'].includes(order.payment_status)) return needsReview('ORDER_NOT_AWAITING_PAYMENT')

  const payments = repository.paymentsForOrder(order.id)
  if (isHandmade) {
    const deposit = payments.filter((payment) => payment.payment_stage === 'deposit')
    const balance = payments.filter((payment) => payment.payment_stage === 'balance')
    if (deposit.length !== 1 || balance.length !== 1 || deposit[0].status !== 'paid'
      || deposit[0].payment_method !== 'bank_transfer' || balance[0].status === 'paid') return needsReview('HANDMADE_BALANCE_NOT_DUE')
    const subtotalCents = toCents(order.subtotal)
    const totalCents = toCents(order.total_amount)
    const expectedDeposit = subtotalCents == null ? null : ((subtotalCents + 100n) / 200n) * 100n
    const depositCents = toCents(deposit[0].amount)
    const balanceCents = toCents(balance[0].amount)
    if (expectedDeposit == null || totalCents == null || depositCents !== expectedDeposit
      || balanceCents !== totalCents - expectedDeposit) return needsReview('HANDMADE_PAYMENT_STATE_INVALID')
    if (balance[0].payment_method !== 'bank_transfer') return needsReview('PAYMENT_METHOD_MISMATCH')
    if (!['pending', 'unpaid'].includes(balance[0].status)) return needsReview('PAYMENT_NOT_PENDING')
    const transferCents = BigInt(payload.transferAmount) * 100n
    if (transferCents !== balanceCents) return needsReview('AMOUNT_MISMATCH')
    return repository.withPaymentLock(balance[0].id, async () => {
      if (balance[0].status === 'paid' || order.payment_status === 'paid') return needsReview('PAYMENT_ALREADY_PAID')
      balance[0].status = 'paid'
      balance[0].paid_at = 'mock-sepay-paid-at'
      order.payment_status = 'paid'
      mark('matched', { orderId: order.id, paymentId: balance[0].id })
      return { httpStatus: 200, body: { success: true }, authentication: 'passed', paymentOutcome: 'matched', orderId: order.id, paymentId: balance[0].id }
    })
  }
  if (payments.length !== 1) return needsReview('PAYMENT_NOT_UNIQUE')
  const payment = payments[0]
  if (payment.payment_method !== 'bank_transfer' || ![null, undefined, 'full'].includes(payment.payment_stage)) return needsReview('PAYMENT_SCOPE_NOT_FULL')
  if (payment.status === 'paid' || payment.paid_at) return needsReview('PAYMENT_ALREADY_PAID')
  if (!['pending', 'unpaid'].includes(payment.status)) return needsReview('PAYMENT_NOT_PENDING')

  const expectedCents = toCents(order.total_amount)
  const paymentCents = toCents(payment.amount)
  const transferCents = BigInt(payload.transferAmount) * 100n
  if (expectedCents == null || paymentCents == null || paymentCents !== expectedCents || transferCents !== expectedCents) {
    return needsReview('AMOUNT_MISMATCH')
  }

  return repository.withPaymentLock(payment.id, async () => {
    // Re-read mutable mock state while holding the lock. Production must do
    // this with a real DB transaction and SELECT ... FOR UPDATE.
    if (payment.status === 'paid' || payment.paid_at || order.payment_status === 'paid') return needsReview('PAYMENT_ALREADY_PAID')
    payment.status = 'paid'
    payment.paid_at = 'mock-sepay-paid-at'
    order.payment_status = 'paid'
    order.order_status = 'confirmed'
    mark('matched', { orderId: order.id, paymentId: payment.id })
    return { httpStatus: 200, body: { success: true }, authentication: 'passed', paymentOutcome: 'matched', orderId: order.id, paymentId: payment.id }
  })
}

function makeSignedRequest(payload, secret, timestamp) {
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8')
  const signature = crypto.createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]))
    .digest('hex')
  return { rawBody, headers: { 'x-sepay-timestamp': String(timestamp), 'x-sepay-signature': `sha256=${signature}` } }
}

module.exports = { authenticateRawWebhook, createMemoryRepository, handleSePayMockWebhook, makeSignedRequest }
