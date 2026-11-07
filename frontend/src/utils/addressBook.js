export function addressToCheckoutForm(address) {
  return {
    receiver_name: address?.receiver_name || '',
    receiver_phone: address?.receiver_phone || '',
    address_detail: address?.address_line || '',
    ward: address?.ward || '',
    district: address?.district || '',
    city: address?.province || '',
  }
}

export function formatCheckoutShippingAddress(formData) {
  return [formData.address_detail, formData.ward, formData.district, formData.city]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(', ')
}
