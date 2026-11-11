export function addressToCheckoutForm(address, includeCoordinates = false) {
  return {
    receiver_name: address?.receiver_name || '',
    receiver_phone: address?.receiver_phone || '',
    address_detail: address?.address_line || '',
    ward: address?.ward || '',
    district: address?.district || '',
    city: address?.province || '',
    latitude: includeCoordinates ? address?.latitude ?? null : null,
    longitude: includeCoordinates ? address?.longitude ?? null : null,
  }
}

export function formatCheckoutShippingAddress(formData) {
  return [formData.address_detail, formData.ward, formData.district, formData.city]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(', ')
}

export function applyMapAddressToAddressForm(current, mapAddress = {}, coordinates = {}, manualFields = new Set()) {
  const mappedValueOrCurrent = (field, currentValue, mappedValue) => {
    if (mapAddress.replace_mapped_fields) return String(mappedValue || '').trim() || currentValue || ''
    if (manualFields.has(field)) return currentValue || ''
    return String(mappedValue || '').trim() || currentValue || ''
  }
  return {
    ...current,
    address_line: mappedValueOrCurrent('address_line', current.address_line, mapAddress.address_line),
    ward: mappedValueOrCurrent('ward', current.ward, mapAddress.ward),
    // District remains only for legacy addresses; never infer it from map results.
    district: current.district || '',
    province: mappedValueOrCurrent('province', current.province, mapAddress.province),
    latitude: coordinates.latitude ?? null,
    longitude: coordinates.longitude ?? null,
  }
}

export function applyMapAddressToCheckoutForm(current, mapAddress = {}, coordinates = {}, manualFields = new Set()) {
  const mappedValueOrCurrent = (field, currentValue, mappedValue) => {
    if (mapAddress.replace_mapped_fields) return String(mappedValue || '').trim() || currentValue || ''
    if (manualFields.has(field)) return currentValue || ''
    return String(mappedValue || '').trim() || currentValue || ''
  }
  return {
    ...current,
    address_detail: mappedValueOrCurrent('address_detail', current.address_detail, mapAddress.address_line),
    ward: mappedValueOrCurrent('ward', current.ward, mapAddress.ward),
    // District remains only for legacy address snapshots; new two-tier addresses omit it.
    district: current.district || '',
    city: mappedValueOrCurrent('city', current.city, mapAddress.province),
    latitude: coordinates.latitude ?? null,
    longitude: coordinates.longitude ?? null,
  }
}
