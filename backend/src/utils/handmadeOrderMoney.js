'use strict'

const { depositCents } = require('../services/paymentService')
const { parseVndCents, formatVndCents } = require('./vndMoney')

function calculateHandmadeOrderMoney(quotation) {
  const quantity = Number(quotation?.quantity)
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
    throw Object.assign(new Error('Số lượng trong báo giá không hợp lệ.'), { status: 409, code: 'INVALID_QUOTATION_QUANTITY' })
  }
  let unitCents
  let shippingCents
  let totalCents
  try {
    unitCents = parseVndCents(quotation.unit_price)
    shippingCents = parseVndCents(quotation.shipping_fee)
    totalCents = parseVndCents(quotation.total_amount)
  } catch {
    throw Object.assign(new Error('Báo giá có số tiền không hợp lệ; chưa tạo đơn.'), { status: 409, code: 'INVALID_QUOTATION_MONEY' })
  }
  const subtotalCents = unitCents * BigInt(quantity)
  if (unitCents <= 0n || totalCents !== subtotalCents + shippingCents) {
    throw Object.assign(new Error('Báo giá có số tiền không nhất quán; chưa tạo đơn.'), { status: 409, code: 'QUOTATION_TOTAL_MISMATCH' })
  }
  const subtotal = formatVndCents(subtotalCents)
  const shippingFee = formatVndCents(shippingCents)
  const totalAmount = formatVndCents(totalCents)
  const depositAmount = formatVndCents(depositCents(subtotal))
  return { quantity, subtotal, shippingFee, totalAmount, depositAmount }
}

module.exports = { calculateHandmadeOrderMoney }
