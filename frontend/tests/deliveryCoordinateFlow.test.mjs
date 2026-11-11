import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { addressToCheckoutForm, applyMapAddressToAddressForm, applyMapAddressToCheckoutForm } from '../src/utils/addressBook.js'

test('checkout keeps saved pin only when the full coordinate schema is available', () => {
  const saved = { address_line: '12 Đường Len', latitude: '16.02', longitude: '108.2' }
  assert.equal(addressToCheckoutForm(saved).latitude, null)
  assert.equal(addressToCheckoutForm(saved, true).longitude, '108.2')
})

test('map selection stores coordinates separately and only fills known address pieces', () => {
  const address = { address_line: '', ward: 'Xã Hòa Tiến', district: '', province: 'Đà Nẵng' }
  const form = { address_line: 'Nhà trong kiệt 12', ward: '', district: '', province: '', latitude: null, longitude: null }
  const updated = applyMapAddressToAddressForm(form, address, { latitude: 16.02, longitude: 108.12 })
  assert.equal(updated.address_line, 'Nhà trong kiệt 12')
  assert.equal(updated.ward, 'Xã Hòa Tiến')
  assert.equal(updated.district, '')
  assert.equal(updated.latitude, 16.02)
  assert.equal(updated.longitude, 108.12)
  assert.equal(JSON.stringify(updated).includes('108.12'), true)
})

test('checkout map keeps optional district empty and does not mix coordinates into address text', () => {
  const updated = applyMapAddressToCheckoutForm({ address_detail: 'Nhà 5', ward: '', district: '', city: '', latitude: null, longitude: null },
    { address_line: '', ward: 'Xã Hòa Tiến', district: '', province: 'Đà Nẵng' }, { latitude: 16.02, longitude: 108.12 })
  assert.equal(updated.address_detail, 'Nhà 5')
  assert.equal(updated.district, '')
  assert.equal(updated.latitude, 16.02)
  assert.equal(updated.address_detail.includes('16.02'), false)
})

test('recipient and delivery-note edits keep the pin; address edits invalidate it', async () => {
  const account = await fs.readFile(new URL('../src/pages/AccountAddressBook.jsx', import.meta.url), 'utf8')
  const checkout = await fs.readFile(new URL('../src/pages/Checkout.jsx', import.meta.url), 'utf8')
  const handmadeDeposit = await fs.readFile(new URL('../src/components/HandmadeDepositPanels.jsx', import.meta.url), 'utf8')

  assert.match(account, /\['address_line', 'ward', 'district', 'province'\]\.includes\(name\)[\s\S]{0,150}latitude: null, longitude: null/)
  assert.doesNotMatch(account, /\['receiver_name', 'receiver_phone'[^\]]*\][\s\S]{0,100}latitude: null/)
  assert.match(checkout, /const invalidateCoordinates = \['city', 'ward', 'address_detail'\]\.includes\(name\)/)
  assert.doesNotMatch(checkout, /\['receiver_name', 'receiver_phone', 'note'[^\]]*\][\s\S]{0,100}latitude: null/)
  assert.match(handmadeDeposit, /delivery_note: e\.target\.value \}\)\} \/>/)
  assert.match(handmadeDeposit, /shipping_address: e\.target\.value, latitude: null, longitude: null/)
})

test('admin order detail only loads the map after an explicit click and validates coordinates', async () => {
  const source = await fs.readFile(new URL('../src/pages/AdminOrderDetail.jsx', import.meta.url), 'utf8')
  assert.match(source, /const OrderDeliveryMap = lazy\(\(\) => import\('\.\.\/components\/OrderDeliveryMap'\)\)/)
  assert.match(source, /order\.shipping_latitude != null/)
  assert.match(source, /Number\(order\.shipping_longitude\) <= 180/)
  assert.match(source, /onClick=\{\(\) => setShowDeliveryLocation\(\(shown\) => !shown\)\}/)
  assert.match(source, /showDeliveryLocation && <Suspense/)
})
