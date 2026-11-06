import test from 'node:test'
import assert from 'node:assert/strict'
import { formatVndCents, handmadeDepositCents, parseVndCents, vndCentsToDecimal } from '../src/utils/vndMoney.js'

test('frontend parses Vietnamese grouped money exactly like backend', () => {
  assert.equal(vndCentsToDecimal(parseVndCents('30.000')), '30000.00')
  assert.equal(vndCentsToDecimal(parseVndCents('29.997')), '29997.00')
  assert.equal(vndCentsToDecimal(parseVndCents('15.000')), '15000.00')
  assert.equal(vndCentsToDecimal(parseVndCents('325.000,27')), '325000.27')
})

test('admin form total and deposit use the same cents policy', () => {
  const goods = parseVndCents('400.000')
  const shipping = parseVndCents('30.000')
  assert.equal(formatVndCents(goods + shipping), '430.000đ')
  assert.equal(formatVndCents(handmadeDepositCents(goods)), '200.000đ')
  assert.equal(formatVndCents(goods + shipping - handmadeDepositCents(goods)), '230.000đ')
})

test('valid fractional prices are preserved instead of floating point rounded', () => {
  const goods = parseVndCents('325000.27')
  const shipping = parseVndCents('30000.40')
  assert.equal(vndCentsToDecimal(goods + shipping), '355000.67')
})
