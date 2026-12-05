'use strict'

require('dotenv').config({ quiet: true })
const { isSepayLiveWebhookEnabled } = require('../src/services/sepayWebhookService')
const { getPublicBankTransferQrConfig } = require('../src/services/bankTransferQrConfig')

const env = process.env
const expectedAccount = env.SEPAY_LIVE_BANK_ACCOUNT_NUMBER || ''
const qr = getPublicBankTransferQrConfig(env)
const scopeValid = ['trial', 'ready_made'].includes(env.SEPAY_LIVE_PAYMENT_SCOPE || 'trial')
const handmadeScopeValid = ['trial', 'all'].includes(env.SEPAY_LIVE_HANDMADE_SCOPE || 'trial')
const qrAccountMatches = qr.mode === 'live' && qr.accountNumber === expectedAccount
const liveReady = env.SEPAY_LIVE_MODE === '1'
  && env.SEPAY_TEST_MODE !== '1'
  && isSepayLiveWebhookEnabled(env)
  && scopeValid
  && handmadeScopeValid
  && qrAccountMatches

process.stdout.write(JSON.stringify({
  liveEnabled: env.SEPAY_LIVE_MODE === '1',
  testEnabled: env.SEPAY_TEST_MODE === '1',
  secretConfigured: typeof env.SEPAY_LIVE_WEBHOOK_SECRET === 'string' && env.SEPAY_LIVE_WEBHOOK_SECRET.length >= 16,
  receivingAccountConfigured: /^\d{6,19}$/.test(expectedAccount),
  qrModeLive: qr.mode === 'live',
  receivingAccountMatchesQr: qrAccountMatches,
  paymentScope: env.SEPAY_LIVE_PAYMENT_SCOPE || 'trial',
  handmadeEnabled: env.SEPAY_LIVE_HANDMADE_ENABLED === '1',
  handmadeScope: env.SEPAY_LIVE_HANDMADE_SCOPE || 'trial',
  scopeValid,
  handmadeScopeValid,
  liveReady,
}) + '\n')
process.exitCode = liveReady ? 0 : 1
