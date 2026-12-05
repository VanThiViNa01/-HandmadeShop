import test from 'node:test'
import assert from 'node:assert/strict'
import { formatVoucherOffer, formatVoucherVnd, getVoucherProgramLabel } from '../src/utils/voucherDisplay.js'

test('voucher offers use type-specific labels and VND formatting', () => {
  assert.equal(formatVoucherOffer({ discount_type: 'percent', discount_value: '10.00' }), 'Giảm 10%')
  assert.equal(formatVoucherOffer({ discount_type: 'percent', discount_value: '20' }), 'Giảm 20%')
  assert.equal(formatVoucherOffer({ discount_type: 'fixed', discount_value: '25000.00' }), 'Giảm 25.000đ')
  assert.equal(formatVoucherOffer({ discount_type: 'free_shipping', discount_value: '0' }), 'Miễn phí vận chuyển')
})

test('VND formatting strips zero decimals but preserves real decimal values', () => {
  assert.equal(formatVoucherVnd('80000.00'), '80.000đ')
  assert.equal(formatVoucherVnd('79999.97'), '79.999,97đ')
})

test('voucher program label reflects the real discount type', () => {
  assert.equal(getVoucherProgramLabel('percent'), 'Ưu đãi theo phần trăm')
  assert.equal(getVoucherProgramLabel('fixed'), 'Ưu đãi giảm tiền')
  assert.equal(getVoucherProgramLabel('free_shipping'), 'Ưu đãi vận chuyển')
})
