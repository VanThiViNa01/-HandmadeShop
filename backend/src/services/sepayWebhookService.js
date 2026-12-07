'use strict'

const crypto = require('node:crypto')
const { paymentState, cents, decimal, confirmPaymentInTransaction } = require('./paymentService')
const { createHandmadeDepositIntentService } = require('./handmadeDepositIntentService')

const SEPAY_CLOCK_TOLERANCE_SECONDS = 300
const MAX_RAW_BODY_BYTES = 64 * 1024
const VALID_ORDER_CODE = /^DH\d{6,30}$/
const VALID_DEPOSIT_REFERENCE = /^HMDEP[A-F0-9]{20}$/

function webhookError(status, code) {
  return Object.assign(new Error(code), { status, code })
}

function safeDiagnosticCode(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'UNCLASSIFIED'
}

function logWebhookFailure(environment, stage, error) {
  const safeEnvironment = environment === 'live' ? 'LIVE' : 'TEST'
  console.error(`[SEPAY_${safeEnvironment}_WEBHOOK_ERROR]`, JSON.stringify({
    stage,
    code: safeDiagnosticCode(error),
  }))
}

function readHeader(headers, target) {
  const pair = Object.entries(headers || {}).find(([name]) => name.toLowerCase() === target.toLowerCase())
  return pair ? String(pair[1]) : ''
}

function authenticateRawWebhook({ headers, rawBody, secret, nowSeconds = Math.floor(Date.now() / 1000), toleranceSeconds = SEPAY_CLOCK_TOLERANCE_SECONDS }) {
  if (!Buffer.isBuffer(rawBody)) throw webhookError(400, 'RAW_BODY_REQUIRED')
  if (rawBody.length === 0 || rawBody.length > MAX_RAW_BODY_BYTES) throw webhookError(413, 'RAW_BODY_SIZE_INVALID')
  if (typeof secret !== 'string' || secret.length < 16) throw webhookError(503, 'TEST_WEBHOOK_CONFIG_MISSING')

  const timestamp = readHeader(headers, 'x-sepay-timestamp')
  const signature = readHeader(headers, 'x-sepay-signature')
  if (!/^\d{10}$/.test(timestamp)) throw webhookError(401, 'INVALID_TIMESTAMP')
  const timestampSeconds = Number(timestamp)
  if (!Number.isSafeInteger(timestampSeconds) || Math.abs(nowSeconds - timestampSeconds) > toleranceSeconds) {
    throw webhookError(401, 'TIMESTAMP_OUT_OF_RANGE')
  }
  const match = /^sha256=([a-f0-9]{64})$/i.exec(signature)
  if (!match) throw webhookError(401, 'INVALID_SIGNATURE_FORMAT')

  const expected = crypto.createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]))
    .digest()
  const received = Buffer.from(match[1], 'hex')
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
    throw webhookError(401, 'INVALID_SIGNATURE')
  }

  let payload
  try { payload = JSON.parse(rawBody.toString('utf8')) } catch { throw webhookError(400, 'INVALID_JSON') }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw webhookError(400, 'INVALID_PAYLOAD')
  return payload
}

function validatePayload(payload) {
  const id = payload.id
  const validId = (typeof id === 'string' && /^\d{1,20}$/.test(id))
    || (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0)
  if (!validId) throw webhookError(400, 'INVALID_TRANSACTION_ID')
  if (typeof payload.accountNumber !== 'string' || !/^\d{6,19}$/.test(payload.accountNumber)) {
    throw webhookError(400, 'INVALID_ACCOUNT_NUMBER')
  }
  if (!['in', 'out'].includes(payload.transferType)) throw webhookError(400, 'INVALID_TRANSFER_TYPE')
  if (!Number.isSafeInteger(payload.transferAmount) || payload.transferAmount <= 0) {
    throw webhookError(400, 'INVALID_TRANSFER_AMOUNT')
  }
  if (payload.code != null && (typeof payload.code !== 'string' || payload.code.length > 80)) {
    throw webhookError(400, 'INVALID_PAYMENT_CODE')
  }
  if (typeof payload.gateway !== 'string' || payload.gateway.length > 80
      || typeof payload.transactionDate !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(payload.transactionDate)) {
    throw webhookError(400, 'INVALID_TRANSACTION_METADATA')
  }
  if (payload.referenceCode != null && (typeof payload.referenceCode !== 'string' || payload.referenceCode.length > 100)) {
    throw webhookError(400, 'INVALID_REFERENCE_CODE')
  }
  return { ...payload, id: String(id) }
}

function toCents(value) {
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(value))
  if (!match) return null
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'))
}

function maskedAccount(value) {
  return `${'*'.repeat(Math.max(0, value.length - 4))}${value.slice(-4)}`
}

function reviewSnapshot(payload) {
  // Retain enough sanitized evidence for reconciliation without storing the raw body.
  return JSON.stringify({
    gateway: payload.gateway,
    transactionDate: payload.transactionDate,
    accountNumberMasked: maskedAccount(payload.accountNumber),
    transferType: payload.transferType,
    transferAmount: payload.transferAmount,
    code: payload.code ?? null,
    referenceCode: payload.referenceCode ?? null,
  })
}

async function processSePayEvent({ db, payload: unvalidatedPayload, rawBody, expectedAccountNumber, environment = 'sandbox',
  livePaymentScope = 'trial', allowedOrderCode = null, handmadeLiveEnabled = false,
  handmadePaymentScope = 'trial', handmadeTrialIntentId = null, handmadeDepositService = null }) {
  const payload = validatePayload(unvalidatedPayload)
  if (!['sandbox', 'live'].includes(environment)) throw webhookError(503, 'WEBHOOK_ENVIRONMENT_INVALID')
  if (!Buffer.isBuffer(rawBody)) throw webhookError(400, 'RAW_BODY_REQUIRED')
  if (typeof expectedAccountNumber !== 'string' || !/^\d{6,19}$/.test(expectedAccountNumber)) {
    throw webhookError(503, 'TEST_BANK_ACCOUNT_CONFIG_MISSING')
  }
  if (environment === 'live' && !['trial', 'ready_made'].includes(livePaymentScope)) {
    throw webhookError(503, 'LIVE_PAYMENT_SCOPE_INVALID')
  }
  if (environment === 'live' && livePaymentScope === 'trial'
      && (typeof allowedOrderCode !== 'string' || !VALID_ORDER_CODE.test(allowedOrderCode))) {
    throw webhookError(503, 'LIVE_TRIAL_ORDER_CODE_MISSING')
  }
  if (environment === 'live' && !['trial', 'all'].includes(handmadePaymentScope)) {
    throw webhookError(503, 'LIVE_HANDMADE_SCOPE_INVALID')
  }

  const connection = await db.getConnection()
  let committed = false
  try {
    await connection.beginTransaction()
    let eventId
    try {
      const [insertResult] = await connection.execute(`INSERT INTO payment_provider_events
        (provider, environment, transaction_id, transfer_type, transfer_amount, payment_code,
         provider_reference, payload_sha256, processing_status, review_status, received_at)
        VALUES ('sepay', ?, ?, ?, ?, ?, ?, ?, 'received', 'not_required', NOW(3))`, [
        environment, payload.id, payload.transferType, payload.transferAmount, payload.code ?? null,
        payload.referenceCode ?? null, crypto.createHash('sha256').update(rawBody).digest('hex'),
      ])
      eventId = insertResult.insertId
    } catch (error) {
      if (error?.code !== 'ER_DUP_ENTRY') throw error
      const [existing] = await connection.execute(`SELECT id, processing_status
        FROM payment_provider_events
        WHERE provider = 'sepay' AND environment = ? AND transaction_id = ?
        LIMIT 1 FOR UPDATE`, [environment, payload.id])
      if (!existing.length) throw error
      await connection.commit()
      committed = true
      return { outcome: 'duplicate', eventId: existing[0].id }
    }

    const setEvent = async (status, reviewStatus, reason, order = null, payment = null, note = null) => {
      const [result] = await connection.execute(`UPDATE payment_provider_events SET
        processing_status = ?, review_status = ?, review_reason = ?, payment_id = ?,
        order_id_snapshot = ?, order_code_snapshot = ?, payment_stage_snapshot = ?,
        review_note = ?, processed_at = NOW(3)
        WHERE id = ?`, [status, reviewStatus, reason, payment?.id ?? null, order?.id ?? null,
        order?.order_code ?? (typeof payload.code === 'string' ? payload.code : null),
        payment?.payment_stage ?? null, note, eventId])
      if (result.affectedRows !== 1) throw new Error('SEPAY_EVENT_UPDATE_FAILED')
    }
    const needsReview = async (reason, order = null, payment = null) => {
      await setEvent('needs_review', 'open', reason, order, payment, reviewSnapshot(payload))
      await connection.commit()
      committed = true
      return { outcome: 'needs_review', reason, eventId, orderId: order?.id ?? null, paymentId: payment?.id ?? null }
    }

    if (payload.transferType !== 'in') {
      await setEvent('ignored', 'not_required', 'TRANSFER_OUT', null, null, reviewSnapshot(payload))
      await connection.commit()
      committed = true
      return { outcome: 'ignored_outgoing', eventId }
    }
    if (payload.accountNumber !== expectedAccountNumber) return await needsReview('ACCOUNT_MISMATCH')
    if (typeof payload.code !== 'string' || (!VALID_ORDER_CODE.test(payload.code) && !VALID_DEPOSIT_REFERENCE.test(payload.code))) return await needsReview('INVALID_OR_MISSING_CODE')
    const confirmationKey = `sp_${crypto.createHash('sha256').update(`${environment}:${payload.id}`).digest('base64url').slice(0, 40)}`

    if (VALID_DEPOSIT_REFERENCE.test(payload.code)) {
      if (environment !== 'live' || handmadeLiveEnabled !== true) return await needsReview('HANDMADE_AUTOMATION_DISABLED')
      if (handmadePaymentScope === 'trial' && !/^\d{1,18}$/.test(String(handmadeTrialIntentId || ''))) {
        return await needsReview('HANDMADE_TRIAL_INTENT_NOT_CONFIGURED')
      }
      if (!handmadeDepositService || typeof handmadeDepositService.sepaySchemaReady !== 'function'
          || typeof handmadeDepositService.confirmSePayInTransaction !== 'function'
          || !await handmadeDepositService.sepaySchemaReady()) return await needsReview('HANDMADE_SCHEMA_NOT_READY')
      const [intents] = await connection.execute(`SELECT id FROM handmade_deposit_intents
        WHERE qr_reference = ? LIMIT 2`, [payload.code])
      if (intents.length !== 1) return await needsReview(intents.length ? 'AMBIGUOUS_DEPOSIT_REFERENCE' : 'DEPOSIT_REFERENCE_NOT_FOUND')
      if (handmadePaymentScope === 'trial' && String(intents[0].id) !== String(handmadeTrialIntentId)) {
        return await needsReview('HANDMADE_TRIAL_INTENT_MISMATCH')
      }
      let result
      try {
        result = await handmadeDepositService.confirmSePayInTransaction({ connection, intentId: intents[0].id,
          amount: String(payload.transferAmount), bankTransactionCode: payload.id, confirmationKey })
      } catch (error) {
        if (error?.code === 'ER_DUP_ENTRY') return await needsReview('BANK_TRANSACTION_ALREADY_USED')
        if (error?.status === 404 || error?.status === 409) return await needsReview(/^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'DEPOSIT_NOT_ELIGIBLE')
        throw error
      }
      if (!result?.order?.id || !result?.intent?.payment_id || !result?.order?.order_code) {
        throw new Error('SEPAY_HANDMADE_DEPOSIT_LINK_INCOMPLETE')
      }
      await setEvent('matched', 'not_required', null, result.order, { id: result.intent.payment_id, payment_stage: 'deposit' }, reviewSnapshot(payload))
      await connection.commit()
      committed = true
      return { outcome: result.replayed ? 'matched_reconciled' : 'matched', eventId, orderId: result.order.id, paymentId: result.intent.payment_id }
    }
    if (environment === 'live' && livePaymentScope === 'trial' && payload.code !== allowedOrderCode) {
      return await needsReview('LIVE_TRIAL_ORDER_CODE_MISMATCH')
    }

    const [orders] = await connection.execute(`SELECT * FROM orders
      WHERE order_code = ? LIMIT 2 FOR UPDATE`, [payload.code])
    if (orders.length !== 1) return await needsReview(orders.length ? 'AMBIGUOUS_ORDER_CODE' : 'ORDER_NOT_FOUND')
    const order = orders[0]
    if (order.custom_request_id != null) {
      if (environment !== 'live' || handmadeLiveEnabled !== true) return await needsReview('HANDMADE_AUTOMATION_DISABLED', order)
      if (handmadePaymentScope === 'trial' && !/^\d{1,18}$/.test(String(handmadeTrialIntentId || ''))) {
        return await needsReview('HANDMADE_TRIAL_INTENT_NOT_CONFIGURED', order)
      }
      const [intents] = await connection.execute(`SELECT id, status, order_id FROM handmade_deposit_intents
        WHERE order_id = ? LIMIT 2`, [order.id])
      if (intents.length !== 1 || intents[0].status !== 'confirmed' || String(intents[0].order_id) !== String(order.id)) {
        return await needsReview('HANDMADE_DEPOSIT_NOT_CONFIRMED', order)
      }
      if (handmadePaymentScope === 'trial' && String(intents[0].id) !== String(handmadeTrialIntentId)) {
        return await needsReview('HANDMADE_TRIAL_INTENT_MISMATCH', order)
      }
      if (!['bank_transfer'].includes(order.payment_method)) return await needsReview('PAYMENT_METHOD_MISMATCH', order)
      if (['cancelled','canceled','completed'].includes(order.order_status) || order.cancel_request_status === 'pending') {
        return await needsReview('ORDER_CANCELLED_OR_CANCEL_PENDING', order)
      }
      const [payments] = await connection.execute('SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE', [order.id])
      let state
      try { state = paymentState(order, payments) } catch { return await needsReview('HANDMADE_PAYMENT_STATE_INVALID', order) }
      if (state.stage !== 'balance' || state.paid !== state.deposit || state.amount <= 0n || state.pending && !['pending','unpaid'].includes(state.pending.status)) {
        return await needsReview('HANDMADE_BALANCE_NOT_DUE', order)
      }
      if ((state.pending?.payment_method || order.payment_method) !== 'bank_transfer') {
        return await needsReview('PAYMENT_METHOD_MISMATCH', order, state.pending)
      }
      const transferCents = BigInt(payload.transferAmount) * 100n
      if (transferCents !== state.amount) return await needsReview('AMOUNT_MISMATCH', order, state.pending)
      const confirmation = await confirmPaymentInTransaction(connection, { orderId: order.id, actorId: null,
        confirmationSource: 'sepay', schemaReady: true,
        body: { payment_scope: 'balance', amount: decimal(state.amount), expected_paid_amount: decimal(state.paid), confirmation_key: confirmationKey } })
      const [confirmed] = await connection.execute('SELECT id, payment_stage FROM payments WHERE confirmation_key = ? AND order_id = ? LIMIT 1', [confirmationKey, order.id])
      if (!confirmed.length || confirmed[0].payment_stage !== 'balance') throw new Error('SEPAY_HANDMADE_BALANCE_READBACK_FAILED')
      await setEvent('matched', 'not_required', null, order, confirmed[0], reviewSnapshot(payload))
      await connection.commit()
      committed = true
      return { outcome: confirmation.replayed ? 'matched_reconciled' : 'matched', eventId, orderId: order.id, paymentId: confirmed[0].id }
    }
    if (order.payment_method !== 'bank_transfer') return await needsReview('NOT_BANK_TRANSFER', order)
    if (order.order_status === 'cancelled' || order.order_status === 'canceled' || order.order_status === 'completed'
        || order.cancel_request_status === 'pending') return await needsReview('ORDER_CANCELLED_OR_CANCEL_PENDING', order)
    if (order.order_status !== 'pending') return await needsReview('ORDER_NOT_AWAITING_PAYMENT', order)
    if (!['pending', 'unpaid'].includes(order.payment_status)) return await needsReview('ORDER_NOT_AWAITING_PAYMENT', order)

    const [payments] = await connection.execute(`SELECT * FROM payments
      WHERE order_id = ? ORDER BY id FOR UPDATE`, [order.id])
    if (payments.length !== 1) return await needsReview('PAYMENT_NOT_UNIQUE', order)
    const payment = payments[0]
    if (payment.payment_method !== 'bank_transfer') return await needsReview('PAYMENT_METHOD_MISMATCH', order, payment)
    if (payment.payment_stage != null && payment.payment_stage !== 'full') {
      return await needsReview('PAYMENT_SCOPE_NOT_FULL', order, payment)
    }
    if (payment.status === 'paid' || payment.paid_at || order.payment_status === 'paid') {
      return await needsReview('PAYMENT_ALREADY_PAID', order, payment)
    }
    if (!['pending', 'unpaid'].includes(payment.status)) return await needsReview('PAYMENT_NOT_PENDING', order, payment)

    const expectedCents = toCents(order.total_amount)
    const paymentCents = toCents(payment.amount)
    const transferCents = BigInt(payload.transferAmount) * 100n
    if (expectedCents == null || paymentCents !== expectedCents || transferCents !== expectedCents) {
      return await needsReview('AMOUNT_MISMATCH', order, payment)
    }

    const [paymentResult] = await connection.execute(`UPDATE payments SET status = 'paid', paid_at = NOW(3),
      payment_stage = COALESCE(payment_stage, 'full')
      WHERE id = ? AND order_id = ? AND status IN ('pending','unpaid') AND paid_at IS NULL`, [payment.id, order.id])
    if (paymentResult.affectedRows !== 1) return await needsReview('PAYMENT_CHANGED_DURING_PROCESSING', order, payment)

    const [orderResult] = await connection.execute(`UPDATE orders SET payment_status = 'paid',
      order_status = CASE WHEN order_status = 'pending' THEN 'confirmed' ELSE order_status END
      WHERE id = ? AND payment_status IN ('pending','unpaid') AND order_status NOT IN ('cancelled','canceled')
        AND COALESCE(cancel_request_status, '') <> 'pending'`, [order.id])
    if (orderResult.affectedRows !== 1) throw new Error('SEPAY_ORDER_CHANGED_DURING_PROCESSING')

    await setEvent('matched', 'not_required', null, order, { ...payment, payment_stage: payment.payment_stage || 'full' }, reviewSnapshot(payload))
    await connection.commit()
    committed = true
    return { outcome: 'matched', eventId, orderId: order.id, paymentId: payment.id }
  } catch (error) {
    if (!committed) {
      try { await connection.rollback() } catch { /* Preserve original failure; never acknowledge uncommitted work. */ }
    }
    throw error
  } finally {
    connection.release()
  }
}

function resolveWebhookConfig(mode, env) {
  const prefix = mode === 'live' ? 'SEPAY_LIVE' : 'SEPAY_TEST'
  const secret = env[`${prefix}_WEBHOOK_SECRET`]
  const expectedAccountNumber = env[`${prefix}_BANK_ACCOUNT_NUMBER`]
  // Trial remains the fail-safe default. Expanding beyond one explicit order requires
  // the operator to set SEPAY_LIVE_PAYMENT_SCOPE=ready_made after approval.
  const livePaymentScope = mode === 'live' ? (env.SEPAY_LIVE_PAYMENT_SCOPE || 'trial') : null
  // Trial remains the fail-safe default. Expanding Handmade requires an explicit all scope.
  const handmadePaymentScope = mode === 'live' ? (env.SEPAY_LIVE_HANDMADE_SCOPE || 'trial') : null
  const trialOrderCode = mode === 'live' && livePaymentScope === 'trial' ? env.SEPAY_LIVE_TRIAL_ORDER_CODE : null
  if (mode === 'live' && env.SEPAY_LIVE_MODE !== '1') return null
  if (mode === 'live' && !['trial', 'ready_made'].includes(livePaymentScope)) return null
  if (mode === 'live' && !['trial', 'all'].includes(handmadePaymentScope)) return null
  if (typeof secret !== 'string' || secret.length < 16
      || typeof expectedAccountNumber !== 'string' || !/^\d{6,19}$/.test(expectedAccountNumber)
      || (mode === 'live' && livePaymentScope === 'trial'
        && (typeof trialOrderCode !== 'string' || !VALID_ORDER_CODE.test(trialOrderCode)))) return null
  const handmadeLiveEnabled = mode === 'live' && env.SEPAY_LIVE_HANDMADE_ENABLED === '1'
  const handmadeTrialIntentId = mode === 'live' ? env.SEPAY_LIVE_HANDMADE_TRIAL_INTENT_ID || null : null
  return { secret, expectedAccountNumber, trialOrderCode, livePaymentScope, handmadeLiveEnabled,
    handmadePaymentScope, handmadeTrialIntentId }
}

function isSepayLiveWebhookEnabled(env = process.env) {
  return resolveWebhookConfig('live', env) !== null
}

function createSepayWebhookHandler({ db, mode, isTestMode, isGuardVerified, env = process.env, nowSeconds = () => Math.floor(Date.now() / 1000), handmadeDepositService = null }) {
  const environment = mode === 'live' ? 'live' : 'sandbox'
  return async function sepayWebhookHandler(req, res) {
    if (mode === 'live' && !isSepayLiveWebhookEnabled(env)) return res.status(404).json({ success: false })
    if (mode !== 'live' && (mode !== 'test' || isTestMode !== true || typeof isGuardVerified !== 'function' || isGuardVerified() !== true)) {
      return res.status(404).json({ success: false })
    }
    const config = resolveWebhookConfig(mode === 'live' ? 'live' : 'test', env)
    if (!config) {
      const code = mode === 'live' ? 'LIVE_WEBHOOK_CONFIG_MISSING' : 'TEST_WEBHOOK_CONFIG_MISSING'
      logWebhookFailure(environment, 'configuration', { code })
      return res.status(503).json({ success: false })
    }
    let stage = 'authenticate_and_validate'
    try {
      const payload = validatePayload(authenticateRawWebhook({
        headers: req.headers, rawBody: req.body, secret: config.secret, nowSeconds: nowSeconds(),
      }))
      stage = 'database_event_processing'
      const depositService = handmadeDepositService || (environment === 'live' && config.handmadeLiveEnabled
        ? createHandmadeDepositIntentService({ pool: db, env }) : null)
      await processSePayEvent({ db, payload, rawBody: req.body, expectedAccountNumber: config.expectedAccountNumber,
        environment, livePaymentScope: config.livePaymentScope || 'trial', allowedOrderCode: config.trialOrderCode,
        handmadeLiveEnabled: config.handmadeLiveEnabled, handmadePaymentScope: config.handmadePaymentScope || 'trial',
        handmadeTrialIntentId: config.handmadeTrialIntentId, handmadeDepositService: depositService })
      return res.status(200).json({ success: true })
    } catch (error) {
      logWebhookFailure(environment, stage, error)
      const status = Number.isInteger(error?.status) ? error.status : 503
      return res.status(status).json({ success: false })
    }
  }
}

function createSepayTestWebhookHandler(options) {
  return createSepayWebhookHandler({ ...options, mode: 'test' })
}

function createSepayLiveWebhookHandler(options) {
  return createSepayWebhookHandler({ ...options, mode: 'live' })
}

module.exports = {
  MAX_RAW_BODY_BYTES,
  SEPAY_CLOCK_TOLERANCE_SECONDS,
  authenticateRawWebhook,
  createSepayLiveWebhookHandler,
  createSepayTestWebhookHandler,
  createSepayWebhookHandler,
  isSepayLiveWebhookEnabled,
  processSePayEvent,
  toCents,
  validatePayload,
}

