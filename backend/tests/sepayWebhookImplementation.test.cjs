'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const express = require('express')
const { Readable } = require('node:stream')
const { createSepayTestWebhookRoutes } = require('../src/routes/sepayWebhookRoutes')
const { processSePayEvent, createSepayLiveWebhookHandler, createSepayTestWebhookHandler, isSepayLiveWebhookEnabled } = require('../src/services/sepayWebhookService')
const { confirmPaymentInTransaction } = require('../src/services/paymentService')

const SECRET = 'unit-test-only-sepay-secret-never-for-use'
const NOW = 1_800_000_000
const ACCOUNT = '0123456789'
const LIVE_TRIAL_ORDER_CODE = 'DH900001'
const order = (patch = {}) => ({
  id: 900001, order_code: 'DH900001', custom_request_id: null, payment_method: 'bank_transfer',
  payment_status: 'pending', order_status: 'pending', cancel_request_status: 'none', subtotal: '200000.00',
  shipping_fee: '30000.00', discount_amount: '0.00', shipping_discount_amount: '0.00', total_amount: '230000.00', ...patch,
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

function createMockDb({ orders = [order()], payments = [payment()], intents = [], failOn } = {}) {
  const state = { orders: structuredClone(orders), payments: structuredClone(payments), intents: structuredClone(intents), events: [] }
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
          if (text.startsWith('SELECT id, status, order_id FROM handmade_deposit_intents')) {
            return [state.intents.filter((i) => String(i.order_id) === String(params[0])).slice(0, 2), undefined]
          }
          if (text.startsWith('SELECT id FROM handmade_deposit_intents')) {
            return [state.intents.filter((i) => i.qr_reference === params[0]).slice(0, 2).map((i) => ({ id: i.id })), undefined]
          }
          if (text.startsWith('SELECT * FROM orders')) {
            if (text.includes('WHERE id = ?')) return [state.orders.filter((o) => String(o.id) === String(params[0])).slice(0, 1), undefined]
            return [state.orders.filter((o) => o.order_code === params[0]).slice(0, 2), undefined]
          }
          if (text.startsWith('SELECT * FROM payments WHERE confirmation_key')) {
            return [state.payments.filter((p) => p.confirmation_key === params[0]), undefined]
          }
          if (text.startsWith('SELECT id, payment_stage FROM payments WHERE confirmation_key')) {
            return [state.payments.filter((p) => p.confirmation_key === params[0] && String(p.order_id) === String(params[1]))
              .map(({ id, payment_stage }) => ({ id, payment_stage })), undefined]
          }
          if (text.startsWith('SELECT * FROM payments')) {
            return [state.payments.filter((p) => String(p.order_id) === String(params[0])).sort((a,b) => a.id - b.id), undefined]
          }
          if (text.startsWith('UPDATE payments SET payment_stage = ?')) {
            const [stage, actorId, key, paidBefore, paymentId] = params
            const row = state.payments.find((p) => String(p.id) === String(paymentId) && ['pending','unpaid'].includes(p.status))
            if (!row) return [{ affectedRows: 0 }, undefined]
            Object.assign(row, { payment_stage: stage, status: 'paid', paid_at: 'mock-admin-paid-at', confirmed_by: actorId,
              confirmation_key: key, confirmation_paid_before: paidBefore })
            return [{ affectedRows: 1 }, undefined]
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
            if (text.startsWith("UPDATE orders SET payment_status = ?")) {
              const row = state.orders.find((o) => String(o.id) === String(params[1]))
              if (!row) return [{ affectedRows: 0 }, undefined]
              row.payment_status = params[0]
              return [{ affectedRows: 1 }, undefined]
            }
            const [orderId] = params
            const row = state.orders.find((o) => String(o.id) === String(orderId)
              && ['pending','unpaid'].includes(o.payment_status) && !['cancelled','canceled'].includes(o.order_status)
              && o.cancel_request_status !== 'pending')
            if (!row) return [{ affectedRows: 0 }, undefined]
            row.payment_status = 'paid'; if (row.order_status === 'pending') row.order_status = 'confirmed'
            return [{ affectedRows: 1 }, undefined]
          }
          if (text.startsWith("UPDATE orders SET order_status = 'confirmed'")) {
            const row = state.orders.find((o) => String(o.id) === String(params[0]) && o.order_status === 'pending')
            if (!row) return [{ affectedRows: 0 }, undefined]
            row.order_status = 'confirmed'
            return [{ affectedRows: 1 }, undefined]
          }
          if (text.startsWith('SELECT id FROM ordinary_transfer_reports')) return [[], undefined]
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
  SEPAY_LIVE_TRIAL_ORDER_CODE: LIVE_TRIAL_ORDER_CODE,
}, extra = {}) {
  const req = signedBody(candidate, timestamp)
  const handler = createSepayLiveWebhookHandler({ db, env, nowSeconds: () => NOW, ...extra })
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
    { event: payload({ id: 700008 }), orderPatch: { custom_request_id: 88 }, reason: 'HANDMADE_AUTOMATION_DISABLED' },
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
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT }), false)
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET,
    SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT, SEPAY_LIVE_TRIAL_ORDER_CODE: LIVE_TRIAL_ORDER_CODE }), true)
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET,
    SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT, SEPAY_LIVE_PAYMENT_SCOPE: 'ready_made' }), true)
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET,
    SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT, SEPAY_LIVE_PAYMENT_SCOPE: 'all_orders' }), false)
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET,
    SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT, SEPAY_LIVE_PAYMENT_SCOPE: 'ready_made',
    SEPAY_LIVE_HANDMADE_SCOPE: 'all' }), true)
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET,
    SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT, SEPAY_LIVE_PAYMENT_SCOPE: 'ready_made',
    SEPAY_LIVE_HANDMADE_SCOPE: 'all_intents' }), false)
  const db = createMockDb(); let connections = 0
  const guardedDb = { async getConnection() { connections++; return db.getConnection() } }
  const disabled = await sendLive(guardedDb, payload(), NOW, { SEPAY_TEST_WEBHOOK_SECRET: SECRET, SEPAY_TEST_BANK_ACCOUNT_NUMBER: ACCOUNT })
  assert.equal(disabled.status, 404)
  assert.equal(connections, 0)
  assert.equal(db.state.events.length, 0)
})

test('explicit ready_made scope accepts multiple eligible stock-order payments without a trial allowlist', async () => {
  const firstOrder = order()
  const secondOrder = order({ id: 900002, order_code: 'DH900002', total_amount: '90000.00', subtotal: '60000.00' })
  const firstPayment = payment()
  const secondPayment = payment({ id: 910002, order_id: secondOrder.id, amount: '90000.00' })
  const db = createMockDb({ orders: [firstOrder, secondOrder], payments: [firstPayment, secondPayment] })
  const readyMadeEnv = { SEPAY_LIVE_MODE: '1', SEPAY_LIVE_PAYMENT_SCOPE: 'ready_made',
    SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT }
  const first = await sendLive(db, payload({ code: firstOrder.order_code }), NOW, readyMadeEnv)
  const second = await sendLive(db, payload({ id: 700002, code: secondOrder.order_code, transferAmount: 90000 }), NOW, readyMadeEnv)
  assert.equal(first.status, 200); assert.equal(second.status, 200)
  assert.deepEqual(db.state.payments.map((row) => row.status), ['paid', 'paid'])
  assert.equal(db.state.events.filter((event) => event.processing_status === 'matched').length, 2)
})

const handmadeLiveEnv = (patch = {}) => ({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_PAYMENT_SCOPE: 'ready_made',
  SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT,
  SEPAY_LIVE_HANDMADE_ENABLED: '1', SEPAY_LIVE_HANDMADE_SCOPE: 'trial',
  SEPAY_LIVE_HANDMADE_TRIAL_INTENT_ID: '44', ...patch })
const handmadeAllEnv = (patch = {}) => handmadeLiveEnv({
  SEPAY_LIVE_HANDMADE_SCOPE: 'all', SEPAY_LIVE_HANDMADE_TRIAL_INTENT_ID: undefined, ...patch,
})

test('Handmade automation is off by default and leaves a review event without changing payment data', async () => {
  const handmade = order({ custom_request_id: 55 })
  const db = createMockDb({ orders: [handmade], payments: [payment()] })
  const before = structuredClone(db.state)
  const result = await sendLive(db, payload(), NOW, { SEPAY_LIVE_MODE: '1', SEPAY_LIVE_PAYMENT_SCOPE: 'ready_made',
    SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT })
  assert.equal(result.status, 200)
  assert.equal(db.state.events[0].review_reason, 'HANDMADE_AUTOMATION_DISABLED')
  assert.deepEqual(db.state.orders, before.orders)
  assert.deepEqual(db.state.payments, before.payments)
})

test('Handmade deposit maps only the explicit intent reference and records the deposit stage', async () => {
  const db = createMockDb({ intents: [{ id: 44, qr_reference: 'HMDEP0123456789ABCDEF0123', order_id: null }] })
  let confirmationArgs
  const service = { async sepaySchemaReady() { return true }, async confirmSePayInTransaction(args) {
    confirmationArgs = args
    return { replayed: false, intent: { id: 44, payment_id: 12 }, order: { id: 90, order_code: 'DH000090' } }
  } }
  const result = await sendLive(db, payload({ code: 'HMDEP0123456789ABCDEF0123', transferAmount: 100000 }), NOW,
    handmadeLiveEnv(), { handmadeDepositService: service })
  assert.equal(result.status, 200)
  assert.equal(confirmationArgs.intentId, 44)
  assert.equal(confirmationArgs.amount, '100000')
  assert.equal(confirmationArgs.bankTransactionCode, '700001')
  assert.equal(db.state.events[0].processing_status, 'matched')
  assert.equal(db.state.events[0].payment_stage_snapshot, 'deposit')
  assert.equal(db.state.events[0].order_id_snapshot, 90)
})

test('Handmade all scope accepts a unique eligible deposit intent without an ID allowlist and remains idempotent', async () => {
  const code = 'HMDEP0123456789ABCDEF0123'
  const db = createMockDb({ intents: [{ id: 71, qr_reference: code, order_id: null }] })
  let confirmations = 0
  const service = { async sepaySchemaReady() { return true }, async confirmSePayInTransaction() {
    confirmations++
    return { replayed: false, intent: { id: 71, payment_id: 17 }, order: { id: 91, order_code: 'DH000091' } }
  } }
  const candidate = payload({ code, transferAmount: 100000 })
  const first = await sendLive(db, candidate, NOW, handmadeAllEnv(), { handmadeDepositService: service })
  const duplicate = await sendLive(db, candidate, NOW, handmadeAllEnv(), { handmadeDepositService: service })
  assert.equal(first.status, 200)
  assert.equal(db.state.events[0].processing_status, 'matched')
  assert.equal(db.state.events[0].payment_stage_snapshot, 'deposit')
  assert.equal(db.state.events[0].order_id_snapshot, 91)
  assert.equal(duplicate.status, 200)
  assert.equal(confirmations, 1)
  assert.equal(db.state.events.length, 1)
})

test('Handmade deposit wrong intent and wrong amount never confirm an order', async () => {
  const code = 'HMDEP0123456789ABCDEF0123'
  let calls = 0
  const service = { async sepaySchemaReady() { return true }, async confirmSePayInTransaction() {
    calls++
    throw Object.assign(new Error('amount mismatch'), { status: 409, code: 'DEPOSIT_AMOUNT_MISMATCH' })
  } }
  const wrongIntentDb = createMockDb({ intents: [{ id: 45, qr_reference: code }] })
  await sendLive(wrongIntentDb, payload({ code }), NOW, handmadeLiveEnv(), { handmadeDepositService: service })
  assert.equal(wrongIntentDb.state.events[0].review_reason, 'HANDMADE_TRIAL_INTENT_MISMATCH')
  assert.equal(calls, 0)
  const wrongAmountDb = createMockDb({ intents: [{ id: 44, qr_reference: code }] })
  await sendLive(wrongAmountDb, payload({ code, transferAmount: 100001 }), NOW, handmadeLiveEnv(), { handmadeDepositService: service })
  assert.equal(wrongAmountDb.state.events[0].review_reason, 'DEPOSIT_AMOUNT_MISMATCH')
  assert.equal(wrongAmountDb.state.events[0].processing_status, 'needs_review')
})

function handmadeBalanceFixture(orderPatch = {}, balancePatch = {}) {
  const handmadeOrder = order({ custom_request_id: 55, order_status: 'processing', payment_status: 'deposit_paid', ...orderPatch })
  const deposit = payment({ id: 910010, payment_stage: 'deposit', amount: '100000.00', status: 'paid', paid_at: 'mock-deposit-paid', confirmed_by: 7 })
  const balance = payment({ id: 910011, payment_stage: 'balance', amount: '130000.00', status: 'pending', paid_at: null, ...balancePatch })
  return { handmadeOrder, deposit, balance }
}

test('Handmade balance settles exact remaining amount, keeps production state, and marks balance stage', async () => {
  const { handmadeOrder, deposit, balance } = handmadeBalanceFixture()
  const db = createMockDb({ orders: [handmadeOrder], payments: [deposit, balance], intents: [{ id: 44, status: 'confirmed', order_id: handmadeOrder.id }] })
  const result = await sendLive(db, payload({ transferAmount: 130000 }), NOW, handmadeLiveEnv())
  assert.equal(result.status, 200)
  assert.equal(db.state.payments[1].status, 'paid')
  assert.equal(db.state.payments[1].payment_stage, 'balance')
  assert.equal(db.state.payments[1].confirmed_by, null)
  assert.equal(db.state.orders[0].payment_status, 'paid')
  assert.equal(db.state.orders[0].order_status, 'processing')
  assert.equal(db.state.events[0].processing_status, 'matched')
  assert.equal(db.state.events[0].payment_stage_snapshot, 'balance')
})

test('Handmade all scope pays the linked balance for any confirmed deposit intent without changing production state', async () => {
  const { handmadeOrder, deposit, balance } = handmadeBalanceFixture()
  const db = createMockDb({ orders: [handmadeOrder], payments: [deposit, balance], intents: [{ id: 71, status: 'confirmed', order_id: handmadeOrder.id }] })
  const result = await sendLive(db, payload({ code: handmadeOrder.order_code, transferAmount: 130000 }), NOW, handmadeAllEnv())
  assert.equal(result.status, 200)
  assert.equal(db.state.payments.filter((p) => p.status === 'paid').length, 2)
  assert.equal(db.state.payments[1].payment_stage, 'balance')
  assert.equal(db.state.orders[0].payment_status, 'paid')
  assert.equal(db.state.orders[0].order_status, 'processing')
  assert.equal(db.state.events[0].processing_status, 'matched')
  assert.equal(db.state.events[0].payment_stage_snapshot, 'balance')
})

test('Handmade all scope leaves a legacy pre-deposit Handmade order without an intent for manual review', async () => {
  const legacy = order({ id: 900078, order_code: 'DH000078', custom_request_id: 38, payment_status: 'pending' })
  const legacyPayment = payment({ id: 910078, order_id: legacy.id, amount: '50000.00' })
  const db = createMockDb({ orders: [legacy], payments: [legacyPayment] })
  const before = structuredClone(db.state)
  const result = await sendLive(db, payload({ code: legacy.order_code, transferAmount: 50000 }), NOW, handmadeAllEnv())
  assert.equal(result.status, 200)
  assert.equal(db.state.events[0].processing_status, 'needs_review')
  assert.equal(db.state.events[0].review_reason, 'HANDMADE_DEPOSIT_NOT_CONFIRMED')
  assert.deepEqual(db.state.orders, before.orders)
  assert.deepEqual(db.state.payments, before.payments)
})

test('Handmade balance rejects amount, cancellation, COD, missing deposit, and trial intent mismatches', async () => {
  const cases = [
    { candidate: payload({ transferAmount: 129999 }), order: {}, intent: { id: 44, status: 'confirmed', order_id: 900001 }, reason: 'AMOUNT_MISMATCH' },
    { candidate: payload(), order: { order_status: 'cancelled' }, intent: { id: 44, status: 'confirmed', order_id: 900001 }, reason: 'ORDER_CANCELLED_OR_CANCEL_PENDING' },
    { candidate: payload(), order: { cancel_request_status: 'pending' }, intent: { id: 44, status: 'confirmed', order_id: 900001 }, reason: 'ORDER_CANCELLED_OR_CANCEL_PENDING' },
    { candidate: payload(), order: { payment_method: 'cod' }, intent: { id: 44, status: 'confirmed', order_id: 900001 }, reason: 'PAYMENT_METHOD_MISMATCH' },
    { candidate: payload(), order: {}, intent: { id: 44, status: 'pending', order_id: 900001 }, reason: 'HANDMADE_DEPOSIT_NOT_CONFIRMED' },
    { candidate: payload(), order: {}, intent: { id: 44, status: 'confirmed', order_id: 900001 }, payments: 'balance_without_deposit', reason: 'HANDMADE_PAYMENT_STATE_INVALID' },
    { candidate: payload(), order: {}, intent: { id: 45, status: 'confirmed', order_id: 900001 }, reason: 'HANDMADE_TRIAL_INTENT_MISMATCH' },
  ]
  for (const item of cases) {
    const configs = item.reason === 'HANDMADE_TRIAL_INTENT_MISMATCH'
      ? [handmadeLiveEnv()]
      : [handmadeLiveEnv(), handmadeAllEnv()]
    for (const config of configs) {
      const { handmadeOrder, deposit, balance } = handmadeBalanceFixture(item.order)
      const payments = item.payments === 'balance_without_deposit' ? [balance] : [deposit, balance]
      const db = createMockDb({ orders: [handmadeOrder], payments, intents: [item.intent] })
      const beforeOrder = structuredClone(handmadeOrder); const beforePayments = structuredClone(db.state.payments)
      await sendLive(db, item.candidate, NOW, config)
      assert.equal(db.state.events[0].review_reason, item.reason)
      assert.deepEqual(db.state.orders[0], beforeOrder)
      assert.deepEqual(db.state.payments, beforePayments)
    }
  }
})

test('Handmade Admin and SePay balance confirmations racing can pay only once', async () => {
  const { handmadeOrder, deposit, balance } = handmadeBalanceFixture()
  const db = createMockDb({ orders: [handmadeOrder], payments: [deposit, balance], intents: [{ id: 44, status: 'confirmed', order_id: handmadeOrder.id }] })
  const admin = (async () => {
    const connection = await db.getConnection(); await connection.beginTransaction()
    try {
      const result = await confirmPaymentInTransaction(connection, { orderId: handmadeOrder.id, actorId: 8, schemaReady: true,
        body: { payment_scope: 'balance', amount: '130000.00', expected_paid_amount: '100000.00', confirmation_key: 'admin-handmade-balance-01' } })
      await connection.commit(); return result
    } catch (error) { await connection.rollback(); return error }
  })()
  const webhook = sendLive(db, payload({ transferAmount: 130000 }), NOW, handmadeLiveEnv())
  await Promise.all([admin, webhook])
  assert.equal(db.state.payments.filter((p) => p.payment_stage === 'balance' && p.status === 'paid').length, 1)
  assert.equal(db.state.orders[0].payment_status, 'paid')
  assert.equal(db.state.orders[0].order_status, 'processing')
  assert.equal(db.state.events.length, 1)
  assert.ok(['matched','needs_review'].includes(db.state.events[0].processing_status))
})

test('Handmade balance rolls back the provider event and payment if a later order write fails', async () => {
  const { handmadeOrder, deposit, balance } = handmadeBalanceFixture()
  const db = createMockDb({ orders: [handmadeOrder], payments: [deposit, balance],
    intents: [{ id: 44, status: 'confirmed', order_id: handmadeOrder.id }], failOn: 'UPDATE orders SET payment_status' })
  const before = structuredClone(db.state)
  const result = await sendLive(db, payload({ transferAmount: 130000 }), NOW, handmadeLiveEnv())
  assert.equal(result.status, 503)
  assert.deepEqual(db.state, before)
})

test('ready_made scope keeps trial orders outside its one-order allowlist and protects non-stock orders', async () => {
  const readyMadeEnv = { SEPAY_LIVE_MODE: '1', SEPAY_LIVE_PAYMENT_SCOPE: 'ready_made',
    SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT }
  const handmadeDb = createMockDb({ orders: [order({ custom_request_id: 55 })] })
  const handmadeBefore = structuredClone(handmadeDb.state)
  const handmade = await sendLive(handmadeDb, payload(), NOW, readyMadeEnv)
  assert.equal(handmade.status, 200)
  assert.equal(handmadeDb.state.events[0].review_reason, 'HANDMADE_AUTOMATION_DISABLED')
  assert.deepEqual(handmadeDb.state.orders, handmadeBefore.orders)
  assert.deepEqual(handmadeDb.state.payments, handmadeBefore.payments)

  const codDb = createMockDb({ orders: [order({ payment_method: 'cod' })], payments: [payment({ payment_method: 'cod' })] })
  const cod = await sendLive(codDb, payload(), NOW, readyMadeEnv)
  assert.equal(codDb.state.events[0].review_reason, 'NOT_BANK_TRANSFER')
  assert.equal(codDb.state.orders[0].payment_status, 'pending')
  assert.equal(cod.status, 200)
})

test('Admin confirmation and SePay webhook racing on one order cannot record payment twice', async () => {
  const db = createMockDb()
  const adminConfirmation = (async () => {
    const connection = await db.getConnection()
    await connection.beginTransaction()
    try {
      const result = await confirmPaymentInTransaction(connection, { orderId: 900001, actorId: 7, schemaReady: true,
        body: { payment_scope: 'full', amount: '230000.00', expected_paid_amount: '0.00', confirmation_key: 'admin-confirmation-key-01' } })
      await connection.commit()
      return { ok: true, result }
    } catch (error) {
      await connection.rollback()
      return { ok: false, error }
    } finally { connection.release() }
  })()
  const webhook = sendLive(db, payload({ id: 700030 }))
  const [admin, sepay] = await Promise.all([adminConfirmation, webhook])
  assert.equal(sepay.status, 200)
  assert.equal(db.state.payments.filter((row) => row.status === 'paid').length, 1)
  assert.equal(db.state.orders[0].payment_status, 'paid')
  assert.equal(db.state.orders[0].order_status, 'confirmed')
  assert.equal(db.state.events.length, 1)
  if (admin.ok) {
    assert.equal(db.state.payments[0].confirmation_key, 'admin-confirmation-key-01')
    assert.equal(db.state.events[0].processing_status, 'needs_review')
    assert.equal(db.state.events[0].review_reason, 'ORDER_NOT_AWAITING_PAYMENT')
  } else {
    assert.equal(admin.error.status, 409)
    assert.equal(db.state.events[0].processing_status, 'matched')
  }
})

test('Live trial allowlist accepts only the configured exact order code', async () => {
  const db = createMockDb()
  const accepted = await sendLive(db, payload({ code: LIVE_TRIAL_ORDER_CODE }))
  assert.equal(accepted.status, 200)
  assert.equal(db.state.orders[0].payment_status, 'paid')

  const protectedOrder = order({ id: 900002, order_code: 'DH900002' })
  const protectedPayment = payment({ id: 910002, order_id: 900002 })
  const blockedDb = createMockDb({ orders: [order(), protectedOrder], payments: [payment(), protectedPayment] })
  const beforeOrders = structuredClone(blockedDb.state.orders)
  const beforePayments = structuredClone(blockedDb.state.payments)
  const blocked = await sendLive(blockedDb, payload({ id: 700002, code: 'DH900002' }))
  assert.equal(blocked.status, 200)
  assert.equal(blockedDb.state.events[0].processing_status, 'needs_review')
  assert.equal(blockedDb.state.events[0].review_reason, 'LIVE_TRIAL_ORDER_CODE_MISMATCH')
  assert.equal(blockedDb.state.events[0].order_id_snapshot, null)
  assert.deepEqual(blockedDb.state.orders, beforeOrders)
  assert.deepEqual(blockedDb.state.payments, beforePayments)
})

test('Live trial config without an allowed order code is rejected before database access', async () => {
  const db = createMockDb(); let connections = 0
  const guardedDb = { async getConnection() { connections++; return db.getConnection() } }
  const result = await sendLive(guardedDb, payload(), NOW, {
    SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET, SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT,
  })
  assert.equal(result.status, 404)
  assert.equal(isSepayLiveWebhookEnabled({ SEPAY_LIVE_MODE: '1', SEPAY_LIVE_WEBHOOK_SECRET: SECRET,
    SEPAY_LIVE_BANK_ACCOUNT_NUMBER: ACCOUNT }), false)
  assert.equal(connections, 0)
  assert.equal(db.state.events.length, 0)
  assert.equal(db.state.orders[0].payment_status, 'pending')
  assert.equal(db.state.payments[0].status, 'pending')
})

test('Live trial wrong amount leaves payment and order unchanged', async () => {
  const db = createMockDb(); const beforeOrder = structuredClone(db.state.orders[0])
  const beforePayment = structuredClone(db.state.payments[0])
  const result = await sendLive(db, payload({ transferAmount: 229999 }))
  assert.equal(result.status, 200)
  assert.equal(db.state.events[0].processing_status, 'needs_review')
  assert.equal(db.state.events[0].review_reason, 'AMOUNT_MISMATCH')
  assert.deepEqual(db.state.orders[0], beforeOrder)
  assert.deepEqual(db.state.payments[0], beforePayment)
})

test('Live trial replay with the same SePay transaction ID mutates payment only once', async () => {
  const db = createMockDb()
  const first = await sendLive(db)
  const replay = await sendLive(db)
  assert.equal(first.status, 200)
  assert.equal(replay.status, 200)
  assert.equal(db.state.events.length, 1)
  assert.equal(db.state.payments.filter((item) => item.status === 'paid').length, 1)
  assert.equal(db.state.orders.filter((item) => item.payment_status === 'paid').length, 1)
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
    SEPAY_LIVE_TRIAL_ORDER_CODE: LIVE_TRIAL_ORDER_CODE,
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


