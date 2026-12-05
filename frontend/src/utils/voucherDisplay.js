const vndFormatter = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })
const percentFormatter = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })

export function formatVoucherVnd(value) {
  const amount = Number(value)
  if (!Number.isFinite(amount)) return '0đ'
  return `${vndFormatter.format(amount)}đ`
}

export function formatVoucherOffer(voucher) {
  if (voucher?.discount_type === 'free_shipping') return 'Miễn phí vận chuyển'
  if (voucher?.discount_type === 'percent') {
    const percent = Number(voucher.discount_value)
    return `Giảm ${Number.isFinite(percent) ? percentFormatter.format(percent) : 0}%`
  }
  return `Giảm ${formatVoucherVnd(voucher?.discount_value)}`
}

export function getVoucherProgramLabel(discountType) {
  if (discountType === 'free_shipping') return 'Ưu đãi vận chuyển'
  if (discountType === 'percent') return 'Ưu đãi theo phần trăm'
  return 'Ưu đãi giảm tiền'
}

export function formatVoucherExpiry(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('vi-VN')
}
