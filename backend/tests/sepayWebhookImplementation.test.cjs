'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const express = require('express')
const { Readable } = require('node:stream')
const { createSepayTestWebhookRoutes } = require('../src/routes/sepayWebhookRoutes')
const { processSePayEvent, createSepayLiveWebhookHandler, createSepayTestWebhookHandler, isSepayLiveWebhookEnabled } = require('../src/services/sepayWebhookService')

const SECRET = 'unit-test-only-sepay-secret-never-for-use'
const NOW = 1_800_000_000
const ACCOUNT = '0123456789'
const order = (patch = {}) => ({
  id: 900001, order_code: 'DH900001', custom_request_id: null, payment_method: 'bank_transfer',
  payment_status: 'pending', order_status: 'pending', cancel_request_status: 'none', total_amount: '230000.00', ...patch,
})
const payment = (patch = {}) => ({
  id: 910001, order_id: 900001, payment_method: 'bank_transfer', payment_stage: 'full',
  amount: '230000.00', status: 'pending', paid_at: null, ...patch,
})
const payload = (patch = {}) => ({
  id: 700001, gateway: 'MBBank', transactionDate: '2026-11-21 10:00:00', accountNumber: ACCOUNT,
  subAccount: '', code: 'DH900001', content: 'DH900001 thanh toan', transferType: 'in',
  transferAmount: 230000, accumulated: 1234567, referenceCode: 'FT-MOCK-700001', ...patch,
})
function signedBody(value = payload(), timestamp = NOW, secret = SECRET) {
  const rawBody = Buffer.from(JSON.stringify(value), 'utf8')
  const signature = crypto.createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody])).digest('hex')
  return { rawBody, headers: { 'x-sepay-timestamp': String(timestamp), 'x-sepay-signature': `sha256=${signature}` } }
}

function createMockDb({ orders = [order()], payments = [payment()], failOn } = {}) {
  const state = { orders: structuredClone(orders), payments: structuredClone(payments), events: [] }
  let nextEventId = 1
  let transactionTail = Promise.resolve()
  const db = {
    state,
    async getConnection() {
      let releaseLock
      let snapshot
      let lockHeld = false
      return {
        async beginTransaction() {
          const prior = transactionTail
          transactionTail = new Promise((resolve) => { releaseLock = resolve })
          await prior
          lockHeld = true
          snapshot = structuredClone(state)
        },
        async execute(sql, params = []) {
          const text = sql.replace(/\s+/g, ' ').trim()
          if (failOn && text.startsWith(failOn)) throw Object.assign(new Error('mock database failure'), { code: 'MOCK_DB_FAILURE' })
          if (text.startsWith('INSERT INTO payment_provider_events')) {
            const [environment, transactionId, transferType, amount, code, providerReference, payloadHash] = params
            if (state.events.some((e) => e.provider === 'sepay' && e.environment === environment && e.transaction_id === transactionId)) {
              throw Object.assign(new Error('duplicate provider event'), { code: 'ER_DUP_ENTRY' })
            }
            const row = { id: nextEventId++, provider: 'sepay', environment, transaction_id: transactionId,
              transfer_type: transferType, transfer_amount: amount, payment_code: code,
              provider_reference: providerReference, payload_sha256: payloadHash, processing_status: 'received',
              review_status: 'not_required', review_reason: null, payment_id: null, order_id_snapshot: null,
              order_code_snapshot: null, payment_stage_snapshot: null, review_note: null }
            state.events.push(row)
            return [{ insertId: row.id, affectedRows: 1 }, undefined]
          }
          if (text.startsWith('SELECT id, processing_status FROM payment_provider_events')) {
            return [state.events.filter((e) => e.provider === 'sepay' && e.environment === params[0] && e.transaction_id === params[1]).map((e) => ({ id: e.id, processing_status: e.processing_status })), undefined]
          }
          if (text.startsWith('SELECT * FROM orders')) {
            return [state.orders.filter((o) => o.order_code === params[0]).slice(0, 2), undefined]
          }
          if (text.startsWith('SELECT * FROM payments')) {
            return [state.payments.filter((p) => String(p.order_id) === String(params[0])).sort((a,b) => a.id - b.id), undefined]
          }
          if (text.startsWith('UPDATE payments SET status')) {
            const [paymentId, orderId] = params
            const row = state.payments.find((p) => String(p.id) === String(paymentId) && String(p.order_id) === String(orderId)
              && ['pending','unpaid'].includes(p.status) && p.paid_at == null)
            if (!row) return [{ affectedRows: 0 }, undefined]
            row.status = 'paid'; row.paid_at = 'mock-paid-at'; row.payment_stage ||= 'full'
            return [{ affectedRows: 1 }, undefined]
          }
          if (text.startsWith('UPDATE orders SET payment_status')) {
            const [orderId] = params
            const row = state.orders.find((o) => String(o.id) === String(orderId)
              && ['pending','unpaid'].includes(o.payment_status) && !['cancelled','canceled'].includes(o.order_status)
              && o.cancel_request_status !== 'pending')
            if (!row) return [{ affectedRows: 0 }, undefined]
            row.payment_status = 'paid'; if (row.order_status === 'pending') row.order_status = 'confirmed'
            return [{ affectedRows: 1 }, undefined]
          }
          if (text.startsWith('UPDATE payment_provider_events SET')) {
            const [status, reviewStatus, reason, paymentId, orderId, orderCode, stage, note, eventId] = params
            const row = state.events.find((e) => String(e.id) === String(eventId))
            if (!row) return [{ affectedRows: 0 }, undefined]
            Object.assign(row, { processing_status: status, review_status: reviewStatus, review_reason: reason,
              payment_id: paymentId, order_id_snapshot: orderId, order_code_snapshot: orderCode,
              payment_stage_snapshot: stage, review_note: note, processed_at: 'mock-processed-at' })
            return [{ affectedRows: 1 }, undefined]
          }
          throw new Error(`Unexpected mock SQL: ${text}`)
        },
        async commit() { if (lockHeld) { lockHeld = false; releaseLock() } },
        async rollback() {
          if (lockHeld) {
            state.orders = snapshot.orders; state.payments = snapshot.payments; state.events = snapshot.events
            lockHeld = false; releaseLock()
          }
        },
        release() {},
      }
    },
  }
  return db
}

async function send(db, candidate = payload(), timestamp = NOW, options = {}) {
  const req = signedBody(candidate, timestamp, options.secret || SECRET)
  const handler = createSepayTestWebhookHandler({
    db, isTestMode: options.isTestMode ?? true,
    isGuardVerified: () => options.guardVerified ?? true,
    env: options.env || { SEPAY_TEST_WEBHOOK_SECRET: SECRET, SEPAY_TEST_BANK_ACCOUNT_NUMBER: ACCOUNT },
    nowSeconds: () => NOW,
  })
  const result = { status: null, body: null }
  const res = { status(code) { result.status = code; return this }, json(body) { result.body = body; return this } }
  await handler({ headers: req.headers, body: req.rawBody }, res)
  return result
}

async function sendLive(db, candidate = payload(), timestamp = NOW, env = {
  SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT,
}) {
  const req = signedBody(candidate, timestamp)
  const handler = createSepayLiveWebhookHandler({ db, env, nowSeconds: () => NOW })
  const result = { status: null, body: null }
  const res = { status(code) { result.status = code; return this }, json(body) { result.body = body; return this } }
  await handler({ headers: req.headers, body: req.rawBody }, res)
  return result
}

test('accepts official raw-body HMAC and commits one valid ordinary bank transfer', async () => {
  const db = createMockDb()
  const result = await send(db)
  assert.equal(result.status, 200); assert.deepEqual(result.body, { success: true })
  assert.equal(db.state.payments[0].status, 'paid')
  assert.equal(db.state.payments[0].paid_at, 'mock-paid-at')
  assert.equal(db.state.orders[0].payment_status, 'paid')
  assert.equal(db.state.orders[0].order_status, 'confirmed')
  assert.equal(db.state.events[0].processing_status, 'matched')
})

test('rejects tampered signature, missing signature and expired timestamp before database access', async () => {
  const db = createMockDb(); let calls = 0
  const guardedDb = { async getConnection() { calls++; return db.getConnection() } }
  const invalid = await send(guardedDb, payload(), NOW, { secret: 'different-test-secret-only' })
  const expired = await send(guardedDb, payload(), NOW - 301)
  assert.equal(invalid.status, 401); assert.equal(expired.status, 401); assert.equal(calls, 0)
})

test('persists review events without changing order/payment for account, code, amount, canceled, COD, handmade and paid cases', async () => {
  const cases = [
    { event: payload({ id: 700002, accountNumber: '9999999999' }), reason: 'ACCOUNT_MISMATCH' },
    { event: payload({ id: 700003, code: 'DH999999' }), reason: 'ORDER_NOT_FOUND' },
    { event: payload({ id: 700004, transferAmount: 229999 }), reason: 'AMOUNT_MISMATCH' },
    { event: payload({ id: 700005 }), orderPatch: { order_status: 'cancelled' }, reason: 'ORDER_CANCELLED_OR_CANCEL_PENDING' },
    { event: payload({ id: 700006 }), orderPatch: { cancel_request_status: 'pending' }, reason: 'ORDER_CANCELLED_OR_CANCEL_PENDING' },
    { event: payload({ id: 700007 }), orderPatch: { payment_method: 'cod' }, reason: 'NOT_BANK_TRANSFER' },
    { event: payload({ id: 700008 }), orderPatch: { custom_request_id: 88 }, reason: 'HANDMADE_NOT_SUPPORTED' },
    { event: payload({ id: 700009 }), paymentPatch: { status: 'paid', paid_at: 'already-paid' }, reason: 'PAYMENT_ALREADY_PAID' },
  ]
  for (const item of cases) {
    const db = createMockDb({ orders: [order(item.orderPatch)], payments: [payment(item.paymentPatch)] })
    const beforeOrder = structuredClone(db.state.orders[0]); const beforePayment = structuredClone(db.state.payments[0])
    const result = await send(db, item.event)
    assert.equal(result.status, 200); assert.deepEqual(result.body, { success: true })
    assert.equal(db.state.events[0].processing_status, 'needs_review')
    assert.equal(db.state.events[0].review_reason, item.reason)
    assert.deepEqual(db.state.orders[0], beforeOrder); assert.deepEqual(db.state.payments[0], beforePayment)
    assert.ok(db.state.events[0].review_note)
  }
})

test('records outgoing transfer as ignored and rejects malformed payloads', async () => {
  const db = createMockDb()
  const outgoing = await send(db, payload({ transferType: 'out' }))
  assert.equal(outgoing.status, 200); assert.equal(db.state.events[0].processing_status, 'ignored')
  const malformed = await send(createMockDb(), payload({ transferAmount: '230000' }))
  assert.equal(malformed.status, 400)
})

test('deduplicates replay and concurrent duplicate provider transaction IDs', async () => {
  const db = createMockDb()
  const results = await Promise.all([send(db), send(db), send(db)])
  assert.equal(results.filter((r) => r.status === 200).length, 3)
  assert.equal(db.state.events.length, 1)
  assert.equal(db.state.payments.filter((p) => p.status === 'paid').length, 1)
})

test('keeps the same provider transaction ID isolated between sandbox and live', async () => {
  const db = createMockDb()
  await processSePayEvent({ db, payload: payload({ id: '700100' }), rawBody: Buffer.from('sandbox'), expectedAccountNumber: ACCOUNT, environment: 'sandbox' })
  const live = await sendLive(db, payload({ id: '700100' }))
  assert.equal(live.status, 200)
  assert.equal(db.state.events.length, 2)
  assert.deepEqual(db.state.events.map((event) => event.environment), ['sandbox', 'live'])
  assert.equal(db.state.events.filter((event) => event.transaction_id === '700100').length, 2)
})

test('Live is disabled unless explicitly enabled with complete Live-only configuration', async () => {
  assert.equal(isSepayLiveWebhookEnabled({}), false)
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET }), false)
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT }), true)
  const db = createMockDb(); let connections = 0
  const guardedDb = { async getConnection() { connections++; return db.getConnection() } }
  const disabled = await sendLive(guardedDb, payload(), NOW, { SEPAY_TEST_WEBHOOK_SECRET: SECRET, SEPAY_TEST_BANK_ACCOUNT_NUMBER: ACCOUNT })
  assert.equal(disabled.status, 404)
  assert.equal(connections, 0)
  assert.equal(db.state.events.length, 0)
})

test('Live verifies its own HMAC secret and idempotently processes a repeated provider ID', async () => {
  const db = createMockDb()
  const accepted = await sendLive(db)
  assert.equal(accepted.status, 200)
  const replay = await sendLive(db)
  assert.equal(replay.status, 200)
  assert.equal(db.state.events.length, 1)
  assert.equal(db.state.events[0].environment, 'live')
  assert.equal(db.state.payments[0].status, 'paid')

  const untouchedDb = createMockDb(); let connections = 0
  const guardedDb = { async getConnection() { connections++; return untouchedDb.getConnection() } }
  const signed = signedBody(payload(), NOW, 'different-unit-test-secret')
  const handler = createSepayLiveWebhookHandler({ db: guardedDb, env: {
    SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT,
  }, nowSeconds: () => NOW })
  const invalidSignature = { status: null, body: null }
  await handler({ headers: signed.headers, body: signed.rawBody }, {
    status(code) { invalidSignature.status = code; return this },
    json(body) { invalidSignature.body = body; return this },
  })
  assert.equal(invalidSignature.status, 401)
  assert.equal(connections, 0)
  assert.equal(untouchedDb.state.events.length, 0)
})

test('different transaction IDs racing for one payment can commit only one payment', async () => {
  const db = createMockDb()
  const results = await Promise.all([send(db, payload({ id: 700010 })), send(db, payload({ id: 700011, referenceCode: 'FT-MOCK-700011' }))])
  assert.equal(db.state.payments.filter((p) => p.status === 'paid').length, 1)
  assert.equal(db.state.events.filter((e) => e.processing_status === 'matched').length, 1)
  assert.equal(db.state.events.filter((e) => e.processing_status === 'needs_review').length, 1)
  assert.equal(results.every((r) => r.status === 200), true)
})

test('rolls back event and payment changes when a later order update fails', async () => {
  const db = createMockDb({ failOn: 'UPDATE orders SET payment_status' })
  const before = structuredClone(db.state)
  const result = await send(db)
  assert.equal(result.status, 503); assert.deepEqual(result.body, { success: false })
  assert.deepEqual(db.state, before)
})

test('fails closed when test guard or test-only secrets are unavailable', async () => {
  const db = createMockDb()
  assert.equal((await send(db, payload(), NOW, { guardVerified: false })).status, 404)
  assert.equal((await send(db, payload(), NOW, { isTestMode: false })).status, 404)
  assert.equal((await send(db, payload(), NOW, { env: {} })).status, 503)
  assert.equal(db.state.events.length, 0)
})

test('Express route raw parser preserves signed bytes before a later express.json middleware', async () => {
  const db = createMockDb()
  const router = createSepayTestWebhookRoutes({ db, isTestMode: true, isGuardVerified: () => true,
    env: { SEPAY_TEST_WEBHOOK_SECRET: SECRET, SEPAY_TEST_BANK_ACCOUNT_NUMBER: ACCOUNT } })
  const route = router.stack.find((layer) => layer.route)?.route
  assert.ok(route)
  const [rawParser, handler] = route.stack.map((layer) => layer.handle)
  const { rawBody, headers } = signedBody(payload(), Math.floor(Date.now() / 1000))
  const req = Readable.from([rawBody])
  req.headers = { ...headers, 'content-type': 'application/json', 'content-length': String(rawBody.length) }
  req.method = 'POST'; req.url = '/'; req.originalUrl = '/api/webhooks/sepay'
  const res = { statusCode: 200, setHeader() {}, end() {} }
  await new Promise((resolve, reject) => rawParser(req, res, (error) => error ? reject(error) : resolve()))
  assert.ok(Buffer.isBuffer(req.body))
  assert.deepEqual(req.body, rawBody)
  const result = { status: null, body: null }
  const response = { status(code) { result.status = code; return this }, json(body) { result.body = body; return this } }
  await handler(req, response)
  assert.equal(result.status, 200); assert.deepEqual(result.body, { success: true })
  assert.equal(db.state.events[0].processing_status, 'matched')
})


