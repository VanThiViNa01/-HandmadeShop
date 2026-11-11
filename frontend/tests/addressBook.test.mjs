import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { addressToCheckoutForm, formatCheckoutShippingAddress } from '../src/utils/addressBook.js'

test('saved address fills checkout recipient and location without changing other checkout fields', () => {
  const mapped = addressToCheckoutForm({ receiver_name: 'Test Name', receiver_phone: '0900000000', address_line: '12 Nguyen Hue', ward: 'Ben Nghe', district: 'Quan 1', province: 'TP HCM', latitude: 10.77, longitude: 106.7 }, true)
  assert.deepEqual(mapped, { receiver_name: 'Test Name', receiver_phone: '0900000000', address_detail: '12 Nguyen Hue', ward: 'Ben Nghe', district: 'Quan 1', city: 'TP HCM', latitude: 10.77, longitude: 106.7 })
  const legacy = addressToCheckoutForm({ receiver_name: 'Test Name', receiver_phone: '0900000000', address_line: '12 Nguyen Hue', ward: 'Ben Nghe', district: 'Quan 1', province: 'TP HCM', latitude: 10.77, longitude: 106.7 })
  assert.equal(legacy.latitude, null)
  assert.equal(legacy.longitude, null)
})

test('checkout keeps its existing order shipping snapshot format for cart and Buy Now payloads', () => {
  assert.equal(formatCheckoutShippingAddress({ address_detail: '12 Nguyen Hue', ward: 'Ben Nghe', district: 'Quan 1', city: 'TP HCM' }), '12 Nguyen Hue, Ben Nghe, Quan 1, TP HCM')
  assert.equal(formatCheckoutShippingAddress({ address_detail: '12 Nguyen Hue', ward: '', district: '', city: 'TP HCM' }), '12 Nguyen Hue, TP HCM')
})

test('new two-level shipping address has no empty district comma; legacy district remains readable', () => {
  assert.equal(formatCheckoutShippingAddress({ address_detail: 'Số 5, Hẻm 2', ward: 'Xã Hòa Tiến', district: '', city: 'Đà Nẵng' }), 'Số 5, Hẻm 2, Xã Hòa Tiến, Đà Nẵng')
  assert.equal(formatCheckoutShippingAddress({ address_detail: 'Số 5', ward: '', district: '', city: 'Đà Nẵng' }), 'Số 5, Đà Nẵng')
  assert.equal(formatCheckoutShippingAddress({ address_detail: 'Số 5', ward: 'Phường cũ', district: 'Quận lịch sử', city: 'TP. Hồ Chí Minh' }), 'Số 5, Phường cũ, Quận lịch sử, TP. Hồ Chí Minh')
})

test('address entry screens use two-level fields without stale district/ward suggestion lists', async () => {
  const checkout = await fs.readFile(new URL('../src/pages/Checkout.jsx', import.meta.url), 'utf8')
  const addressBook = await fs.readFile(new URL('../src/pages/AccountAddressBook.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(checkout, /label htmlFor="district"|checkout-district-options|checkout-ward-options|Quận \/ Huyện/)
  assert.doesNotMatch(addressBook, /<label>Quận \/ huyện/)
  assert.match(checkout, /label htmlFor="ward">Phường \/ Xã/)
  assert.match(checkout, /label htmlFor="city">Tỉnh \/ Thành phố/)
})
