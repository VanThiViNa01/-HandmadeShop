import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {
  addressDetailsFromMapResult,
  addressFieldsFromMapResult,
  createRequestGuard,
  fetchDeliveryGeocoding,
  locateCurrentDeliveryPosition,
  searchDeliveryAddress,
} from '../src/utils/deliveryLocation.js'
import {
  applyMapAddressToAddressForm,
  applyMapAddressToCheckoutForm,
} from '../src/utils/addressBook.js'

test('OpenStreetMap address fields map only to the existing address fields', () => {
  assert.deepEqual(addressFieldsFromMapResult({ address: {
    house_number: '12', road: 'Đường Nguyễn Huệ', suburb: 'Phường Bến Nghé', city_district: 'Quận 1', state: 'TP. Hồ Chí Minh',
  } }), {
    address_line: '12 Đường Nguyễn Huệ', ward: 'Phường Bến Nghé', district: 'Quận 1', province: 'TP. Hồ Chí Minh',
  })

  assert.deepEqual(addressFieldsFromMapResult({ address: {} }), {
    address_line: '', ward: '', district: '', province: '',
  })
})

test('reverse geocoding distinguishes commune-only, street-only, and complete addresses without inventing house numbers', () => {
  const communeOnly = addressDetailsFromMapResult({
    display_name: 'Ấp Bình An, Xã An Bình, Huyện Long Hồ, Vĩnh Long, Việt Nam',
    address: { village: 'Xã An Bình', county: 'Huyện Long Hồ', state: 'Tỉnh Vĩnh Long' },
  })
  assert.equal(communeOnly.address_line, '')
  assert.equal(communeOnly.has_house_number, false)
  assert.equal(communeOnly.has_street_name, false)

  const streetOnly = addressDetailsFromMapResult({
    display_name: 'Đường Lê Lợi, Phường 1, Thành phố Vĩnh Long, Việt Nam',
    address: { road: 'Đường Lê Lợi', suburb: 'Phường 1', city: 'Thành phố Vĩnh Long' },
  })
  assert.equal(streetOnly.address_line, 'Đường Lê Lợi')
  assert.equal(streetOnly.has_house_number, false)
  assert.equal(streetOnly.has_street_name, true)

  const complete = addressDetailsFromMapResult({
    display_name: '15 Đường Lê Lợi, Phường 1, Thành phố Vĩnh Long, Việt Nam',
    address: { house_number: '15', road: 'Đường Lê Lợi', suburb: 'Phường 1', city: 'Thành phố Vĩnh Long' },
  })
  assert.equal(complete.address_line, '15 Đường Lê Lợi')
  assert.equal(complete.has_house_number, true)
  assert.equal(complete.has_street_name, true)
})

test('address search is explicit, restricted to Vietnam, and uses returned geocoder results', async () => {
  const originalFetch = globalThis.fetch
  let requestedUrl = ''
  globalThis.fetch = async (url) => {
    requestedUrl = String(url)
    return { ok: true, json: async () => [{
      lat: '10.77', lon: '106.70', display_name: '12 Đường Nguyễn Huệ, Bến Nghé, Việt Nam',
      address: { house_number: '12', road: 'Đường Nguyễn Huệ', suburb: 'Phường Bến Nghé', state: 'TP. Hồ Chí Minh' },
    }] }
  }

  try {
    const results = await searchDeliveryAddress('Đường Nguyễn Huệ test')
    assert.match(requestedUrl, /countrycodes=vn/)
    assert.match(requestedUrl, /q=%C4%90%C6%B0%E1%BB%9Dng\+Nguy%E1%BB%85n\+Hu%E1%BB%87\+test/)
    assert.equal(results.length, 1)
    assert.deepEqual(results[0].address, {
      address_line: '12 Đường Nguyễn Huệ', ward: 'Phường Bến Nghé', district: '', province: 'TP. Hồ Chí Minh',
      display_name: '12 Đường Nguyễn Huệ, Bến Nghé, Việt Nam', has_house_number: true, has_street_name: true,
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('geocoder service errors are surfaced and do not fabricate a location', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 503 })
  try {
    await assert.rejects(searchDeliveryAddress('Khu vực không khả dụng test'), /đang không phản hồi \(503\)/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('geocoder request times out and offers manual pin or address entry', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
  })
  try {
    await assert.rejects(fetchDeliveryGeocoding('https://example.test/geocode', 5), /mất quá nhiều thời gian.*chọn ghim hoặc nhập địa chỉ thủ công/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('geocoder network failure gives a clear fallback message', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
  try {
    await assert.rejects(fetchDeliveryGeocoding('https://example.test/geocode', 100), /Không thể kết nối dịch vụ tìm địa chỉ.*chọn ghim hoặc nhập địa chỉ thủ công/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('current location permission is requested only when called and denied permission has a manual fallback', async () => {
  let requested = false
  const geolocation = {
    getCurrentPosition: (_success, fail) => {
      requested = true
      fail({ code: 1 })
    },
  }
  assert.equal(requested, false)
  await assert.rejects(locateCurrentDeliveryPosition(geolocation), /chưa cấp quyền định vị/)
  assert.equal(requested, true)
  await assert.rejects(locateCurrentDeliveryPosition(null), /không hỗ trợ định vị/)
})

test('late GPS and search responses cannot replace a newer manual map selection or search', () => {
  const locationSelection = createRequestGuard()
  const gpsRequest = locationSelection.start()
  // A pin click or a selected search result invalidates the pending GPS result.
  locationSelection.invalidate()
  assert.equal(locationSelection.isCurrent(gpsRequest), false)
  let selectedPosition = [10, 106]
  if (locationSelection.isCurrent(gpsRequest)) selectedPosition = [16, 108] // delayed GPS result
  assert.deepEqual(selectedPosition, [10, 106])

  const searches = createRequestGuard()
  const searchA = searches.start()
  const searchB = searches.start()
  assert.equal(searches.isCurrent(searchA), false)
  assert.equal(searches.isCurrent(searchB), true)
  searches.invalidate() // a manual location selection closes stale results
  assert.equal(searches.isCurrent(searchB), false)
})

test('map selection updates the selected place and coordinates while preserving customer-entered house and street details', () => {
  const currentAddress = {
    receiver_name: 'Nguyễn An', receiver_phone: '0900000000', address_line: 'Cũ', ward: 'Phường cũ',
    district: 'Quận cũ', province: 'Tỉnh cũ', is_default: true,
  }
  const mappedAddress = { address_line: '15 Nguyễn Huệ', ward: 'Bến Nghé', district: 'Quận 1', province: 'TP. Hồ Chí Minh' }
  const addressForm = applyMapAddressToAddressForm(currentAddress, mappedAddress, { latitude: 10.77, longitude: 106.7 }, new Set(['address_line']))
  assert.deepEqual(addressForm, { ...currentAddress, ...mappedAddress, address_line: currentAddress.address_line, district: currentAddress.district, latitude: 10.77, longitude: 106.7 })
  assert.equal(addressForm.address_line, currentAddress.address_line)

  const checkout = { receiver_name: 'Nguyễn An', receiver_phone: '0900000000', address_detail: 'Cũ', ward: '', district: '', city: 'Tỉnh cũ', note: 'Giao buổi chiều' }
  const checkoutForm = applyMapAddressToCheckoutForm(checkout, mappedAddress, { latitude: 10.77, longitude: 106.7 }, new Set(['address_detail']))
  assert.deepEqual(checkoutForm, {
    ...checkout, address_detail: 'Cũ', ward: 'Bến Nghé', district: '', city: 'TP. Hồ Chí Minh', latitude: 10.77, longitude: 106.7,
  })
  assert.equal(checkoutForm.shipping_address, undefined)

  const movedAddress = applyMapAddressToAddressForm({ ...currentAddress, latitude: 1, longitude: 2 },
    { address_line: '99 Đường Mới', ward: 'Phường mới', province: 'Thành phố mới' }, { latitude: 0, longitude: 0 }, new Set(['address_line']))
  assert.equal(movedAddress.latitude, 0)
  assert.equal(movedAddress.longitude, 0)
  assert.equal(movedAddress.ward, 'Phường mới')
  assert.equal(movedAddress.province, 'Thành phố mới')
  assert.equal(movedAddress.address_line, currentAddress.address_line)
  const explicitlySelectedAddress = applyMapAddressToAddressForm(currentAddress,
    { address_line: '99 Đường Mới', ward: 'Phường mới', province: 'Thành phố mới', replace_mapped_fields: true },
    { latitude: 16.1, longitude: 108.1 })
  assert.equal(explicitlySelectedAddress.address_line, '99 Đường Mới')

  const partialAddressForm = applyMapAddressToAddressForm(currentAddress, { ward: 'Phường mới' })
  assert.deepEqual(partialAddressForm, { ...currentAddress, ward: 'Phường mới', latitude: null, longitude: null })
  const incompleteMapAddress = addressDetailsFromMapResult({ address: { road: 'Đường mới', suburb: 'Phường mới' } })
  const incompleteAddressForm = applyMapAddressToAddressForm(currentAddress, incompleteMapAddress, {}, new Set(['address_line']))
  assert.equal(incompleteAddressForm.address_line, currentAddress.address_line)
  assert.equal(incompleteAddressForm.ward, 'Phường mới')
  const incompleteCheckoutForm = applyMapAddressToCheckoutForm(checkout, incompleteMapAddress, {}, new Set(['address_detail']))
  assert.equal(incompleteCheckoutForm.address_detail, checkout.address_detail)
  assert.equal(incompleteCheckoutForm.ward, 'Phường mới')
  const emptyCheckoutMapResult = applyMapAddressToCheckoutForm(checkout, {})
  assert.deepEqual(emptyCheckoutMapResult, { ...checkout, latitude: null, longitude: null })
})

test('Vietnamese administrative mapping classifies values, not just Nominatim property names', () => {
  const hoaTienDaNang = addressFieldsFromMapResult({ address: {
    county: 'Xã Hòa Tiến',
    city_district: 'Xã Hòa Tiến',
    municipality: 'Thành phố Đà Nẵng',
  } })
  assert.equal(hoaTienDaNang.ward, 'Xã Hòa Tiến')
  assert.equal(hoaTienDaNang.district, '')
  assert.equal(hoaTienDaNang.province, 'Thành phố Đà Nẵng')

  const cityWard = addressFieldsFromMapResult({ address: {
    city_district: 'Phường Hải Châu',
    city: 'Thành phố Đà Nẵng',
  } })
  assert.equal(cityWard.ward, 'Phường Hải Châu')
  assert.equal(cityWard.district, '')
  assert.equal(cityWard.province, 'Thành phố Đà Nẵng')

  const threeLevels = addressFieldsFromMapResult({ address: {
    village: 'Xã Tân Lập', county: 'Huyện Đan Phượng', state: 'Tỉnh Quảng Nam',
  } })
  assert.deepEqual({ ward: threeLevels.ward, district: threeLevels.district, province: threeLevels.province }, {
    ward: 'Xã Tân Lập', district: 'Huyện Đan Phượng', province: 'Tỉnh Quảng Nam',
  })

  const twoLevels = addressFieldsFromMapResult({ address: {
    commune: 'Xã Hòa Tiến', state: 'Thành phố Đà Nẵng',
  } })
  assert.deepEqual({ ward: twoLevels.ward, district: twoLevels.district, province: twoLevels.province }, {
    ward: 'Xã Hòa Tiến', district: '', province: 'Thành phố Đà Nẵng',
  })

  const unknownAndConflicting = addressFieldsFromMapResult({ address: {
    ward: 'Quận 1',
    county: 'Xã Hòa Tiến',
    village: 'Xã Hòa Tiến',
    municipality: 'Đà Nẵng',
    state: 'Thành phố Huế',
  } })
  assert.deepEqual({ ward: unknownAndConflicting.ward, district: unknownAndConflicting.district, province: unknownAndConflicting.province }, {
    ward: 'Xã Hòa Tiến', district: 'Quận 1', province: 'Thành phố Huế',
  })

  const conflictingWardNames = addressFieldsFromMapResult({ address: {
    ward: 'Phường An Hải', village: 'Xã Hòa Tiến', state: 'Tỉnh Quảng Nam',
  } })
  assert.equal(conflictingWardNames.ward, '')
  assert.equal(conflictingWardNames.province, 'Tỉnh Quảng Nam')

  const unlabeledLegacyLevels = addressFieldsFromMapResult({ address: {
    ward: 'Hòa Tiến', county: 'Hòa Vang', state: 'Đà Nẵng',
  } })
  assert.deepEqual({ ward: unlabeledLegacyLevels.ward, district: unlabeledLegacyLevels.district, province: unlabeledLegacyLevels.province }, {
    ward: '', district: '', province: '',
  })
})

test('uncertain map levels do not copy a commune into district or erase customer-entered details', () => {
  const result = addressDetailsFromMapResult({ address: {
    county: 'Xã Hòa Tiến', municipality: 'Thành phố Đà Nẵng', road: 'Đường A',
  } })
  const currentAddress = {
    receiver_name: 'Khách', receiver_phone: '0900000000', address_line: 'Số 12, Hẻm 3, Đường A',
    ward: '', district: 'Quận/huyện khách đã nhập', province: '', is_default: false,
  }
  const mappedAddress = applyMapAddressToAddressForm(currentAddress, result, {}, new Set(['address_line']))
  assert.equal(mappedAddress.ward, 'Xã Hòa Tiến')
  assert.equal(mappedAddress.district, 'Quận/huyện khách đã nhập')
  assert.equal(mappedAddress.province, 'Thành phố Đà Nẵng')
  assert.equal(mappedAddress.address_line, 'Số 12, Hẻm 3, Đường A')

  const checkout = { address_detail: 'Số 12, Hẻm 3, Đường A', ward: '', district: 'Quận/huyện khách nhập', city: '' }
  const mappedCheckout = applyMapAddressToCheckoutForm(checkout, result, {}, new Set(['address_detail']))
  assert.equal(mappedCheckout.ward, 'Xã Hòa Tiến')
  assert.equal(mappedCheckout.district, 'Quận/huyện khách nhập')
  assert.equal(mappedCheckout.city, 'Thành phố Đà Nẵng')
  assert.equal(mappedCheckout.address_detail, checkout.address_detail)
})

test('picker wiring supports map clicks, draggable pin, cancel without form mutation, and no live autocomplete', async () => {
  const picker = await fs.readFile(new URL('../src/components/DeliveryLocationPicker.jsx', import.meta.url), 'utf8')
  const addressBook = await fs.readFile(new URL('../src/pages/AccountAddressBook.jsx', import.meta.url), 'utf8')
  const checkout = await fs.readFile(new URL('../src/pages/Checkout.jsx', import.meta.url), 'utf8')
  assert.match(picker, /MapClickHandler/)
  assert.match(picker, /draggable/)
  assert.match(picker, /onSubmit=\{handleSearch\}/)
  assert.doesNotMatch(picker, /onChange=\{handleSearch\}/)
  assert.match(picker, /onClick=\{onCancel\}/)
  assert.match(addressBook, /onCancel=\{\(\) => setLocationPickerOpen\(false\)\}/)
  assert.match(checkout, /onCancel=\{\(\) => setLocationPickerOpen\(false\)\}/)
  assert.match(picker, /attribution=.*OpenStreetMap/)
  assert.match(picker, /zoom=\{position \? 15 : VIETNAM_DEFAULT_ZOOM\}/)
  assert.match(picker, /function DeliveryLocationPicker\(\{ onConfirm, onCancel, initialPosition = null \}\)/)
  assert.match(picker, /new ResizeObserver/)
  assert.match(picker, /Đã chọn vị trí/)
  assert.match(picker, /Bản đồ chưa xác định được số nhà\. Vui lòng bổ sung địa chỉ chi tiết để giao hàng chính xác\./)
  assert.match(picker, /Địa chỉ bản đồ nhận diện/)
  assert.match(picker, /reverseLookupDeliveryAddress\(normalizedPosition\[0\], normalizedPosition\[1\]\)/)
  assert.match(picker, /window\.setTimeout\(\(\) =>/)
  assert.match(picker, /positionRef\.current = normalizedPosition/)
  assert.match(picker, /const selectedPosition = normalizePosition\(positionRef\.current\)/)
  assert.match(picker, /resolvedAddressRef\.current/)
  assert.match(picker, /lookupSequence\.current === currentSequence/)
  assert.match(picker, /gpsRequestGuard\.current\.isCurrent\(requestVersion\)/)
  assert.match(picker, /searchRequestGuard\.current\.isCurrent\(requestVersion\)/)
  assert.doesNotMatch(picker, /disabled=\{!position \|\| isConfirming \|\| isResolvingAddress\}/)
  assert.match(addressBook, /applyMapAddressToAddressForm\(current, address, coordinates, manualAddressFields\)/)
  assert.match(checkout, /applyMapAddressToCheckoutForm\(current, address, coordinates, manualAddressFields\)/)
  assert.match(checkout, /latitude: formData\.latitude[\s\S]*longitude: formData\.longitude/)
  assert.doesNotMatch(checkout, /Quận \/ Huyện|checkout-district-options|checkout-ward-options|id="district"/)
})

test('map modal keeps actions visible and constrains map height for desktop and mobile', async () => {
  const css = await fs.readFile(new URL('../src/components/DeliveryLocationPicker.css', import.meta.url), 'utf8')
  assert.match(css, /grid-template-rows:\s*auto minmax\(0, 1fr\) auto/)
  assert.match(css, /\.delivery-location-modal__body\s*\{[^}]*overflow-y:\s*auto/s)
  assert.match(css, /\.delivery-location-modal__actions\s*\{[^}]*background:\s*#fffefa/s)
  assert.match(css, /height:\s*clamp\(300px, 42vh, 360px\)/)
  assert.match(css, /height:\s*clamp\(240px, 36dvh, 300px\)/)
  assert.doesNotMatch(css, /\.delivery-location-results\s*\{[^}]*overflow:\s*auto/s)
})
