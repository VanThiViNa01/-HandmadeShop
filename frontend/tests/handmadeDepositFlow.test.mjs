import test from 'node:test'
import assert from 'node:assert/strict'
import {
  depositConfirmationSignature,
  readAdminDepositIntent,
  readConfirmedDeposit,
  readCreatedCustomerDeposit,
  readCustomerDepositState,
} from '../src/utils/handmadeDepositFlow.js'

const qrConfig = {
  mode: 'live', bankName: 'TEST BANK', bankBin: '999999',
  accountNumber: '0000000000', accountName: 'TEST ONLY ACCOUNT',
}
const intent = (patch = {}) => ({
  id: 51, custom_request_id: 27, status: 'pending',
  qr_reference: 'HMDEP0123456789ABCDEF0123', deposit_amount: '200000.00',
  order_id: null, payment_id: null, ...patch,
})
const response = (data) => ({ data: { success: true, data } })

test('customer deposit state accepts a matching intent and valid live QR config', () => {
  const state = readCustomerDepositState(response({ intent: intent(), qrConfig }), 27)
  assert.equal(state.intent.id, 51)
  assert.equal(state.qrConfig.accountNumber, qrConfig.accountNumber)
})

test('customer deposit state rejects demo QR, mismatched request and malformed reference', () => {
  assert.throws(() => readCustomerDepositState(response({ intent: null, qrConfig: { ...qrConfig, mode: 'demo' } }), 27), /VietQR chưa sẵn sàng/)
  assert.throws(() => readCustomerDepositState(response({ intent: intent({ custom_request_id: 28 }), qrConfig }), 27), /không khớp/)
  assert.throws(() => readCustomerDepositState(response({ intent: intent({ qr_reference: 'DH000051' }), qrConfig }), 27), /không khớp/)
})

test('creation is accepted only after backend returns a pending intent and QR config', () => {
  const data = readCreatedCustomerDeposit(response({ intent: intent(), qrConfig }), 27)
  assert.equal(data.intent.deposit_amount, '200000.00')
  assert.throws(() => readCreatedCustomerDeposit(response({ intent: null, qrConfig }), 27), /chưa xác nhận đã tạo/)
  assert.throws(() => readCreatedCustomerDeposit({ data: { success: false } }, 27), /Không đọc được thông tin/)
})

test('admin can load only an intent belonging to the requested handmade request', () => {
  assert.equal(readAdminDepositIntent(response({ intent: intent() }), 27).id, 51)
  assert.equal(readAdminDepositIntent(response({ intent: null }), 27), null)
  assert.throws(() => readAdminDepositIntent(response({ intent: intent({ custom_request_id: 29 }) }), 27), /không thuộc yêu cầu/)
})

test('admin confirmation requires the linked confirmed intent, payment and order', () => {
  const confirmed = intent({ status: 'confirmed', order_id: 81, payment_id: 92 })
  const result = readConfirmedDeposit(response({ intent: confirmed, order: { id: 81, payment_status: 'deposit_paid' } }), 51)
  assert.equal(result.order.id, 81)
  assert.throws(() => readConfirmedDeposit(response({ intent: confirmed, order: { id: 82, payment_status: 'deposit_paid' } }), 51), /chưa xác nhận đầy đủ/)
  assert.throws(() => readConfirmedDeposit(response({ intent: { ...confirmed, payment_id: null }, order: { id: 81, payment_status: 'deposit_paid' } }), 51), /chưa xác nhận đầy đủ/)
})

test('confirmation idempotency signature is stable per intent and differs across intents', () => {
  assert.equal(depositConfirmationSignature(51, '200000', ' BANK-001 '), depositConfirmationSignature('51', '200000.00', 'BANK-001'))
  assert.notEqual(depositConfirmationSignature(51, '200000', 'BANK-001'), depositConfirmationSignature(52, '200000', 'BANK-001'))
  assert.notEqual(depositConfirmationSignature(51, '200000', 'BANK-001'), depositConfirmationSignature(51, '200001', 'BANK-001'))
})
