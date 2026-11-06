const test = require('node:test')
const assert = require('node:assert/strict')
const { parseVndCents, formatVndCents } = require('../src/utils/vndMoney')
const { validateOffer } = require('../src/controllers/legacyCombinedOfferController')
const { calculateHandmadeOrderMoney } = require('../src/utils/handmadeOrderMoney')

test('Vietnamese and canonical money input remain exact to two decimal places', () => {
  for (const [input, expected] of [
    ['30.000', '30000.00'],
    ['29.997', '29997.00'],
    ['15.000', '15000.00'],
    ['30,000', '30000.00'],
    ['325.000,27', '325000.27'],
    ['325000.27', '325000.27'],
    ['325000,27', '325000.27'],
  ]) assert.equal(formatVndCents(parseVndCents(input)), expected)
})

test('combined offer calculates goods, shipping, total and deposit with integer cents', () => {
  const quote = validateOffer({ unit_price: '400.000', quantity: '1', shipping_fee: '30.000', completion_days: '7' })
  assert.equal(quote.unitValue, '400000.00')
  assert.equal(quote.shippingValue, '30000.00')
  assert.equal(quote.subtotalValue, '400000.00')
  assert.equal(quote.totalValue, '430000.00')
  assert.equal(quote.depositValue, '200000.00')
})

test('handmade order derives balance from the exact confirmed quote total', () => {
  const order = calculateHandmadeOrderMoney({ unit_price: '400000.00', quantity: 1, shipping_fee: '30000.00', total_amount: '430000.00' })
  assert.deepEqual(order, { quantity: 1, subtotal: '400000.00', shippingFee: '30000.00', totalAmount: '430000.00', depositAmount: '200000.00' })
  assert.equal(formatVndCents(parseVndCents(order.totalAmount) - parseVndCents(order.depositAmount)), '230000.00')
})

test('other shipping values and fractional cents are preserved, not rounded', () => {
  assert.equal(validateOffer({ unit_price: '100000', quantity: 1, shipping_fee: '15.000', completion_days: 7 }).totalValue, '115000.00')
  assert.equal(validateOffer({ unit_price: '325.000,27', quantity: 1, shipping_fee: '30.000,40', completion_days: 7 }).totalValue, '355000.67')
  assert.equal(calculateHandmadeOrderMoney({ unit_price: '325000.27', quantity: 1, shipping_fee: '30000.40', total_amount: '355000.67' }).totalAmount, '355000.67')
})

test('order creation rejects a quotation whose stored total disagrees with its components', () => {
  assert.throws(() => calculateHandmadeOrderMoney({ unit_price: '400000.00', quantity: 1, shipping_fee: '30000.00', total_amount: '429997.00' }), { code: 'QUOTATION_TOTAL_MISMATCH' })
})

test('money parser rejects unsupported precision and overflow', () => {
  assert.throws(() => parseVndCents('1.2345'), { message: 'INVALID_MONEY' })
  assert.throws(() => parseVndCents('10000000000.00'), { message: 'INVALID_MONEY' })
})
