export const PAYMENT_METHOD_LABELS = {
  cod: 'Thanh toán khi nhận hàng',
  bank_transfer: 'Chuyển khoản ngân hàng',
}

export const PAYMENT_STATUS_LABELS = {
  unpaid: 'Chưa thanh toán',
  pending: 'Chờ xác nhận thanh toán',
  deposit_paid: 'Đã thanh toán cọc',
  paid: 'Đã thanh toán',
  failed: 'Thanh toán thất bại',
}


const isValidVietQrConfig = (config) => Boolean(
  config
  && config.mode === 'live'
  && /^\d{6}$/.test(String(config.bankBin || ''))
  && /^\d{6,19}$/.test(String(config.accountNumber || ''))
  && /^[A-Z0-9 ]{5,50}$/.test(String(config.accountName || ''))
)

const tlv = (id, value) => {
  const text = String(value)
  if (text.length > 99) throw new Error('VietQR field too long')
  return `${id}${String(text.length).padStart(2, '0')}${text}`
}

const crc16CcittFalse = (text) => {
  let crc = 0xffff
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1)
      crc &= 0xffff
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

const normalizeMemo = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/gi, 'd')
  .replace(/[^A-Za-z0-9 ]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 25)

export const buildVietQrPayload = ({ config, amount, content }) => {
  if (!isValidVietQrConfig(config)) throw new Error('VietQR recipient config is invalid')
  const numericAmount = Number(amount)
  if (!Number.isSafeInteger(numericAmount) || numericAmount <= 0 || String(numericAmount).length > 13) {
    throw new Error('VietQR amount must be a positive VND integer')
  }
  const memo = normalizeMemo(content)
  if (!memo) throw new Error('VietQR transfer memo is required')

  const beneficiary = tlv('00', config.bankBin) + tlv('01', config.accountNumber)
  const merchantAccount = tlv('00', 'A000000727') + tlv('01', beneficiary) + tlv('02', 'QRIBFTTA')
  const withoutCrc = [
    tlv('00', '01'),
    tlv('01', '12'),
    tlv('38', merchantAccount),
    tlv('53', '704'),
    tlv('54', String(numericAmount)),
    tlv('58', 'VN'),
    tlv('62', tlv('08', memo)),
    '6304',
  ].join('')
  return `${withoutCrc}${crc16CcittFalse(withoutCrc)}`
}

export const buildBankTransferQrPayload = ({ amount, content, config }) => {
  if (isValidVietQrConfig(config)) return buildVietQrPayload({ config, amount, content })
  return [
    'DEMO - KHONG CHUYEN TIEN THAT',
    'LEN NHA MINH - VIETQR CHUA BAT',
    `So tien tham khao: ${Number(amount || 0).toLocaleString('vi-VN')} VND`,
    `Noi dung tham khao: ${content || ''}`,
  ].join('\n')
}

export const getPaymentMethodLabel = (value) => PAYMENT_METHOD_LABELS[value] || 'Chưa chọn'
export const getPaymentStatusLabel = (value) => PAYMENT_STATUS_LABELS[value] || value || 'Chưa chọn'
