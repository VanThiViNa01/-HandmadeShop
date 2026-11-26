const isLiveQrConfig = (config) => Boolean(
  config
  && config.mode === 'live'
  && /^\d{6}$/.test(String(config.bankBin || ''))
  && /^\d{6,19}$/.test(String(config.accountNumber || ''))
  && /^[A-Z0-9 ]{5,50}$/.test(String(config.accountName || ''))
  && typeof config.bankName === 'string'
  && config.bankName.trim().length >= 2
)

const isPositiveAmount = (value) => {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0
}

function requireApiData(response, message) {
  if (response?.data?.success !== true || !response.data.data) throw new Error(message)
  return response.data.data
}

export function readCustomerDepositState(response, requestId) {
  const data = requireApiData(response, 'Không đọc được thông tin khoản cọc. Vui lòng tải lại trang.')
  if (!isLiveQrConfig(data.qrConfig)) throw new Error('Thông tin VietQR chưa sẵn sàng. Vui lòng tải lại trang hoặc liên hệ cửa hàng.')

  const intent = data.intent
  if (intent && (String(intent.custom_request_id) !== String(requestId)
    || !['pending', 'confirmed'].includes(intent.status)
    || !/^HMDEP[A-F0-9]{20}$/.test(String(intent.qr_reference || ''))
    || !isPositiveAmount(intent.deposit_amount))) {
    throw new Error('Thông tin khoản cọc không khớp với yêu cầu này. Vui lòng liên hệ cửa hàng.')
  }
  return { intent: intent || null, qrConfig: data.qrConfig, simulationMode: data.simulation_mode === true }
}

export function readCreatedCustomerDeposit(response, requestId) {
  const data = readCustomerDepositState(response, requestId)
  if (!data.intent || data.intent.status !== 'pending') {
    throw new Error('Máy chủ chưa xác nhận đã tạo khoản cọc. Hãy tải lại trang trước khi thử lại.')
  }
  return data
}

export function readAdminDepositIntent(response, requestId) {
  const data = requireApiData(response, 'Không đọc được trạng thái khoản cọc. Vui lòng tải lại trang.')
  const intent = data.intent
  if (intent && (String(intent.custom_request_id) !== String(requestId)
    || !['pending', 'confirmed'].includes(intent.status)
    || !intent.id)) {
    throw new Error('Khoản cọc trả về không thuộc yêu cầu này. Vui lòng tải lại trang.')
  }
  return intent || null
}

export function readConfirmedDeposit(response, intentId) {
  const data = requireApiData(response, 'Máy chủ chưa xác nhận đã nhận cọc và tạo đơn.')
  const intent = data.intent
  const order = data.order
  if (!intent || intent.status !== 'confirmed'
    || String(intent.id) !== String(intentId)
    || !intent.order_id || !intent.payment_id
    || !order?.id || String(order.id) !== String(intent.order_id)
    || order.payment_status !== 'deposit_paid') {
    throw new Error('Phản hồi chưa xác nhận đầy đủ khoản cọc, payment và đơn hàng. Hãy tải lại để đối soát.')
  }
  return data
}

export const depositConfirmationSignature = (intentId, amount, transactionCode) => {
  const amountText = String(amount).trim()
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amountText)
  const canonicalAmount = match
    ? `${BigInt(match[1]).toString()}.${(match[2] || '').padEnd(2, '0')}`
    : amountText
  return JSON.stringify([String(intentId), canonicalAmount, String(transactionCode).trim()])
}
