import test from 'node:test'
import assert from 'node:assert/strict'
import { getHandmadeOrderNextAction, getHandmadeOrderProgress, getOrdinaryOrderProgress, getOrderNextAction } from '../src/utils/orderActions.js'

const handmade = (order_status, payment_status = 'deposit_paid') => ({
  custom_request_id: 27,
  order_status,
  payment_status,
})

test('handmade admin action advances one stage at a time with the requested labels', () => {
  const expected = [
    ['confirmed', 'processing', 'Bắt đầu sản xuất'],
    ['processing', 'ready', 'Xác nhận hoàn thiện sản phẩm'],
    ['ready', 'shipping', 'Bàn giao vận chuyển'],
    ['shipping', 'delivered', 'Xác nhận giao thành công'],
  ]
  for (const [current, nextStatus, label] of expected) {
    assert.deepEqual(getHandmadeOrderNextAction(handmade(current)), {
      nextStatus,
      label,
      disabled: false,
    })
  }
})

test('handmade completion waits for fully confirmed payment and terminal orders have no action', () => {
  const unpaid = getHandmadeOrderNextAction(handmade('delivered', 'deposit_paid'))
  assert.equal(unpaid.nextStatus, 'completed')
  assert.equal(unpaid.disabled, true)
  assert.equal(getHandmadeOrderNextAction(handmade('delivered', 'paid')).disabled, true, 'a paid flag in the list is not proof of fully confirmed receipts')
  assert.equal(getHandmadeOrderNextAction({ ...handmade('delivered', 'paid'), payment_fully_paid: true }).disabled, false)
  assert.equal(getHandmadeOrderNextAction(handmade('completed', 'paid')), null)
  assert.equal(getHandmadeOrderNextAction(handmade('cancelled')), null)
  assert.equal(getHandmadeOrderNextAction({ order_status: 'confirmed' }), null)
})

test('handmade customer timeline follows backend order status and treats cancellation separately', () => {
  const progress = getHandmadeOrderProgress(handmade('ready'))
  assert.equal(progress.currentIndex, 3)
  assert.equal(progress.steps[2].isDone, true)
  assert.equal(progress.steps[3].isCurrent, true)
  assert.equal(progress.steps[4].isDone, false)

  const cancelled = getHandmadeOrderProgress(handmade('cancelled'))
  assert.equal(cancelled.cancelled, true)
  assert.deepEqual(cancelled.steps, [])
})

test('ordinary COD and bank transfer expose payment-specific next actions without merging payment and order state', () => {
  assert.deepEqual(getOrderNextAction({ order_status: 'pending', payment_method: 'cod', custom_request_id: null }), {
    nextStatus: 'confirmed', label: 'Xác nhận đơn', disabled: false,
  })
  const transfer = getOrderNextAction({ order_status: 'pending', payment_method: 'bank_transfer', payment_status: 'pending', custom_request_id: null })
  assert.equal(transfer.disabled, true)
  assert.equal(transfer.label, 'Chờ khách thanh toán')
  assert.equal(getOrderNextAction({ order_status: 'pending', payment_method: 'bank_transfer', payment_status: 'paid', custom_request_id: null }).disabled, true)
  assert.deepEqual(getOrderNextAction({ order_status: 'pending', payment_method: 'bank_transfer', payment_status: 'paid', payment_fully_paid: true, custom_request_id: null }), {
    nextStatus: 'confirmed', label: 'Chuyển sang chờ lấy hàng', disabled: false,
  })
  assert.equal(getOrderNextAction({ order_status: 'confirmed', payment_method: 'cod', custom_request_id: null }).nextStatus, 'shipping')
  assert.equal(getOrderNextAction({ order_status: 'confirmed', payment_method: 'bank_transfer', payment_status: 'paid', custom_request_id: null }).disabled, true)
  assert.equal(getOrderNextAction({ order_status: 'confirmed', payment_method: 'bank_transfer', payment_status: 'paid', payment_fully_paid: true, custom_request_id: null }).nextStatus, 'shipping')
  assert.equal(getOrderNextAction({ order_status: 'delivered', payment_method: 'cod', payment_status: 'unpaid', custom_request_id: null }).disabled, true)
  assert.equal(getOrderNextAction({ order_status: 'delivered', payment_method: 'bank_transfer', payment_status: 'paid', payment_fully_paid: true, custom_request_id: null }).nextStatus, 'completed')
})

test('ordinary customer timeline distinguishes awaiting bank transfer from COD and tracks fulfillment without payment-state shortcuts', () => {
  const waitingTransfer = getOrdinaryOrderProgress({ order_status: 'pending', payment_method: 'bank_transfer', payment_status: 'pending', custom_request_id: null })
  assert.equal(waitingTransfer.steps[0].label, 'Chờ thanh toán')
  assert.equal(waitingTransfer.steps[0].isCurrent, true)

  const waitingCod = getOrdinaryOrderProgress({ order_status: 'pending', payment_method: 'cod', payment_status: 'unpaid', custom_request_id: null })
  assert.equal(waitingCod.steps[0].label, 'Chờ xác nhận')

  const confirmed = getOrdinaryOrderProgress({ order_status: 'confirmed', payment_method: 'bank_transfer', payment_status: 'paid', custom_request_id: null })
  assert.equal(confirmed.steps[1].label, 'Chờ lấy hàng')
  assert.equal(confirmed.steps[1].isCurrent, true)

  const delivered = getOrdinaryOrderProgress({ order_status: 'delivered', custom_request_id: null })
  assert.equal(delivered.steps[3].isCurrent, true)
  assert.equal(delivered.steps[4].isDone, false, 'delivery does not imply order completion')

  const completed = getOrdinaryOrderProgress({ order_status: 'completed', custom_request_id: null })
  assert.equal(completed.steps[4].isCurrent, true)
  assert.equal(getOrdinaryOrderProgress({ order_status: 'cancelled', custom_request_id: null }).cancelled, true)
})
