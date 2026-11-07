import test from 'node:test'
import assert from 'node:assert/strict'
import { addressToCheckoutForm, formatCheckoutShippingAddress } from '../src/utils/addressBook.js'

test('saved address fills checkout recipient and location without changing other checkout fields', () => {
  const mapped = addressToCheckoutForm({ receiver_name: 'Test Name', receiver_phone: '0900000000', address_line: '12 Nguyen Hue', ward: 'Ben Nghe', district: 'Quan 1', province: 'TP HCM' })
  assert.deepEqual(mapped, { receiver_name: 'Test Name', receiver_phone: '0900000000', address_detail: '12 Nguyen Hue', ward: 'Ben Nghe', district: 'Quan 1', city: 'TP HCM' })
})

test('checkout keeps its existing order shipping snapshot format for cart and Buy Now payloads', () => {
  assert.equal(formatCheckoutShippingAddress({ address_detail: '12 Nguyen Hue', ward: 'Ben Nghe', district: 'Quan 1', city: 'TP HCM' }), '12 Nguyen Hue, Ben Nghe, Quan 1, TP HCM')
  assert.equal(formatCheckoutShippingAddress({ address_detail: '12 Nguyen Hue', ward: '', district: '', city: 'TP HCM' }), '12 Nguyen Hue, TP HCM')
})
