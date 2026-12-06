import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import api from '../services/api'
import BankTransferQr from './BankTransferQr'
import { formatVnd, formatVndCents, parseVndCents, handmadeDepositCents } from '../utils/vndMoney'
import { depositConfirmationSignature, readConfirmedDeposit, readCreatedCustomerDeposit } from '../utils/handmadeDepositFlow'

const DeliveryLocationPicker = lazy(() => import('./DeliveryLocationPicker'))

const value = (item) => item == null || item === '' ? '—' : item

const formatConfirmationTime = (value) => value ? new Date(value).toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Đang cập nhật'

export function CustomerHandmadeDepositPanel({ request, qrConfig, initialIntent, simulationMode = false, compactOrderView = false, onCreated, onSimulated }) {
  const [createdIntent, setCreatedIntent] = useState(null)
  const [updatedIntent, setUpdatedIntent] = useState(null)
  const intent = updatedIntent || initialIntent || createdIntent
  const [form, setForm] = useState({ recipient_name: '', recipient_phone: '', shipping_address: '', delivery_note: '' })
  const [busy, setBusy] = useState(false)
  const [reportBusy, setReportBusy] = useState(false)
  const [transferReported, setTransferReported] = useState(false)
  const [reportMessage, setReportMessage] = useState('')
  const [error, setError] = useState('')
  const [coordinateStorageReady, setCoordinateStorageReady] = useState(false)
  const [locationPickerOpen, setLocationPickerOpen] = useState(false)
  const [locationMessage, setLocationMessage] = useState(null)
  useEffect(() => {
    let active = true
    api.get('/addresses').then((response) => {
      if (active) setCoordinateStorageReady(response.data?.capabilities?.delivery_coordinates === true)
    }).catch(() => { if (active) setCoordinateStorageReady(false) })
    return () => { active = false }
  }, [])

  const submit = async (event) => {
    event.preventDefault()
    if (!request?.quotation?.id || busy) return
    setBusy(true); setError('')
    try {
      const response = await api.post(`/custom-requests/${request.id}/deposit-intents`, { quotation_id: request.quotation.id, ...form })
      const result = readCreatedCustomerDeposit(response, request.id)
      setCreatedIntent(result.intent)
      onCreated?.(result)
    } catch (requestError) {
      setError(requestError.response?.data?.message || requestError.message || 'Chưa thể tạo thông tin đặt cọc. Vui lòng tải lại trang.')
    } finally { setBusy(false) }
  }

  if (intent) {
    const isSimulation = intent.confirmation_source === 'simulation'
    const remaining = (() => { try { return formatVndCents(parseVndCents(intent.total_snapshot) - parseVndCents(intent.deposit_amount)) } catch { return 'Đang cập nhật' } })()
    return <section className={`quotation-card handmade-deposit-panel${intent.status === 'confirmed' ? ' handmade-deposit-panel--confirmed' : ''}${compactOrderView ? ' customer-request-compact-deposit-panel' : ''}`} aria-labelledby={compactOrderView ? undefined : 'handmade-deposit-title'}>
      {!compactOrderView && <div className="handmade-deposit-panel__heading">
        <div><span className="section-eyebrow">THANH TOÁN ĐƠN HANDMADE</span><h2 id="handmade-deposit-title">Thanh toán tiền cọc</h2></div>
        <div className="handmade-deposit-badges">
          <span className={`handmade-deposit-status handmade-deposit-status--${intent.status}`}>{intent.status === 'confirmed' ? 'Đặt cọc thành công' : 'Chờ shop xác nhận'}</span>
          {isSimulation && <span className="handmade-deposit-demo-badge">Demo</span>}
        </div>
      </div>}
      {!compactOrderView && <div className={`handmade-deposit-amounts${intent.status === 'confirmed' ? ' handmade-deposit-amounts--confirmed' : ''}`}>
        {intent.status === 'confirmed' ? <>
          <div><span>Tiền cọc đã thanh toán</span><strong>{formatVnd(intent.deposit_amount)}</strong></div>
          <div><span>Số tiền còn lại</span><strong>{remaining}</strong></div>
          <div><span>Tổng giá trị đơn hàng</span><strong>{formatVnd(intent.total_snapshot)}</strong></div>
        </> : <>
          <div><span>Tiền hàng</span><strong>{formatVnd(intent.subtotal_snapshot)}</strong></div>
          <div><span>Phí vận chuyển</span><strong>{formatVnd(intent.shipping_fee_snapshot)}</strong></div>
          <div><span>Cọc 50% tiền hàng</span><strong>{formatVnd(intent.deposit_amount)}</strong></div>
          <div><span>Tổng báo giá</span><strong>{formatVnd(intent.total_snapshot)}</strong></div>
        </>}
      </div>}
      {intent.status === 'pending' && <>
        <BankTransferQr amount={Number(intent.deposit_amount)} content={intent.qr_reference} config={qrConfig} title="VietQR tiền cọc handmade" />
        {simulationMode && <p className="handmade-deposit-disclaimer handmade-deposit-simulation-note">Chế độ trình diễn: thao tác xác nhận sẽ mô phỏng việc nhận tiền cọc.</p>}
        {!simulationMode && <p className="handmade-deposit-disclaimer" role="status">Cửa hàng sẽ xác nhận tiền cọc sau khi kiểm tra giao dịch.</p>}
        {error && <div className="alert alert-danger" role="alert">{error}</div>}
        {reportMessage && <div className="alert alert-success" role="status">{reportMessage}</div>}
        <button className="btn btn-outline-custom" type="button" disabled={reportBusy || transferReported}
          onClick={async () => {
            if (reportBusy || transferReported) return
            setReportBusy(true); setError('')
            try {
              const response = await api.post(`/custom-requests/${request.id}/deposit-intents/report-transfer`)
              if (response.data?.data?.simulated === true) {
                const result = readConfirmedDeposit(response, intent.id)
                setUpdatedIntent(result.intent)
                setReportMessage('Đặt cọc thành công. Đơn hàng Handmade đã được tạo.')
                await onSimulated?.(result)
              } else {
                setTransferReported(true)
                setReportMessage('Đã báo shop. Khoản cọc sẽ được xác nhận sau khi cửa hàng kiểm tra.')
              }
            } catch (requestError) {
              setError(requestError.response?.data?.message || requestError.message || 'Chưa thể báo shop lúc này.')
            } finally { setReportBusy(false) }
          }}>{reportBusy ? (simulationMode ? 'Đang xác nhận tiền cọc…' : 'Đang báo shop…') : transferReported ? 'Đã báo shop' : 'Tôi đã chuyển khoản'}</button>
      </>}
      {intent.status === 'confirmed' && !compactOrderView && <div className="handmade-deposit-success" role="status">
        <span className="handmade-deposit-success__icon" aria-hidden="true">✓</span>
        <div><strong>Đặt cọc thành công</strong>
          <p>{isSimulation ? 'Khoản cọc đã được xác nhận trong chế độ trình diễn.' : intent.confirmation_source === 'sepay' ? 'SePay đã xác nhận tiền cọc và tạo đơn Handmade.' : 'Cửa hàng đã xác nhận tiền cọc và tạo đơn Handmade.'}</p>
          {isSimulation && <small className="handmade-deposit-demo-badge">Demo</small>}
          <small>Thời gian xác nhận: {formatConfirmationTime(intent.confirmed_at)}</small>
        </div>
      </div>}
    </section>
  }

  let deposit = 'Chưa có'
  try {
    const subtotalCents = parseVndCents(request.quotation.unit_price) * BigInt(request.quotation.quantity)
    deposit = formatVndCents(handmadeDepositCents(subtotalCents))
  } catch { /* The backend validates the quote before creating the intent. */ }
  return <section className="quotation-card handmade-deposit-panel" aria-labelledby="handmade-deposit-title">
    <div className="handmade-deposit-panel__heading">
      <div><span className="section-eyebrow">BÁO GIÁ ĐÃ ĐƯỢC XÁC NHẬN</span><h2 id="handmade-deposit-title">Thông tin nhận hàng và đặt cọc</h2></div>
    </div>
    <p className="handmade-deposit-summary">Cọc 50% tiền hàng: <strong>{deposit}</strong>. Phí vận chuyển không tính vào tiền cọc.</p>
    {error && <div className="alert alert-danger" role="alert">{error}</div>}
    <form className="handmade-deposit-form" onSubmit={submit}>
      <label>Người nhận<input className="form-control" maxLength="120" required value={form.recipient_name} onChange={(e) => setForm({ ...form, recipient_name: e.target.value })} /></label>
      <label>Số điện thoại<input className="form-control" maxLength="30" required value={form.recipient_phone} onChange={(e) => setForm({ ...form, recipient_phone: e.target.value })} /></label>
      <label className="handmade-deposit-form__wide">Địa chỉ giao hàng<textarea className="form-control" maxLength="500" rows="3" required value={form.shipping_address} onChange={(e) => { setLocationMessage(null); setForm({ ...form, shipping_address: e.target.value, latitude: null, longitude: null }) }} /></label>
      <div className="handmade-deposit-form__wide handmade-deposit-map-action">
        <button type="button" className="btn btn-outline-custom" disabled={!coordinateStorageReady} onClick={() => setLocationPickerOpen(true)}>Chọn vị trí trên bản đồ</button>
        <small>{coordinateStorageReady ? 'Chọn vị trí sẽ điền địa chỉ nhận diện được; bạn vẫn có thể chỉnh sửa lại.' : 'Lưu vị trí ghim sẽ khả dụng sau khi schema được triển khai.'}</small>
        {locationMessage && <small className={locationMessage.type === 'warning' ? 'handmade-deposit-location-message is-warning' : 'handmade-deposit-location-message'} role="status">{locationMessage.text}</small>}
      </div>
      <label className="handmade-deposit-form__wide">Ghi chú nhận hàng <span>(không bắt buộc)</span><textarea className="form-control" maxLength="2000" rows="2" value={form.delivery_note} onChange={(e) => setForm({ ...form, delivery_note: e.target.value })} /></label>
      <button className="btn btn-primary-custom handmade-deposit-form__wide" type="submit" disabled={busy}>{busy ? 'Đang tạo mã thanh toán…' : 'Tạo thông tin thanh toán cọc'}</button>
    </form>
    {locationPickerOpen && <Suspense fallback={<p role="status">Đang mở bản đồ…</p>}>
      <DeliveryLocationPicker
        initialPosition={form.latitude != null && form.longitude != null ? [Number(form.latitude), Number(form.longitude)] : null}
        onCancel={() => setLocationPickerOpen(false)}
        onConfirm={({ address, coordinates }) => {
          const mappedText = [address?.address_line, address?.ward, address?.district, address?.province].filter(Boolean).join(', ').trim()
            || String(address?.display_name || '').trim()
          setForm((current) => ({ ...current,
            shipping_address: mappedText || current.shipping_address,
            latitude: coordinates.latitude,
            longitude: coordinates.longitude,
          }))
          setLocationMessage(mappedText
            ? { type: 'success', text: 'Đã cập nhật địa chỉ từ vị trí bản đồ. Bạn có thể chỉnh sửa địa chỉ trước khi tiếp tục.' }
            : { type: 'warning', text: 'Chưa lấy được địa chỉ từ bản đồ. Địa chỉ bạn đã nhập được giữ nguyên; vui lòng bổ sung địa chỉ chi tiết.' })
          setLocationPickerOpen(false)
        }}
      />
    </Suspense>}
  </section>
}

export function AdminHandmadeDepositPanel({ intent, onConfirmed }) {
  const [transactionCode, setTransactionCode] = useState('')
  const [amountDraft, setAmountDraft] = useState(null)
  const amount = amountDraft?.intentId === String(intent?.id) ? amountDraft.value : intent?.deposit_amount || ''
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const confirmation = useRef(null)
  if (!intent) return <section className="quotation-card handmade-deposit-panel">
    <span className="section-eyebrow">CHỜ KHÁCH TẠO KHOẢN CỌC</span>
    <h2>Chưa có thông tin thanh toán cọc</h2>
    <p>Đơn hàng chỉ được tạo sau khi khách gửi thông tin nhận hàng và shop xác nhận giao dịch.</p>
  </section>

  const confirm = async (event) => {
    event.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try {
      const signature = depositConfirmationSignature(intent.id, amount, transactionCode)
      if (confirmation.current?.signature !== signature) {
        confirmation.current = { signature, key: globalThis.crypto?.randomUUID?.() || `hdi-${Date.now()}-${Math.random().toString(36).slice(2, 12)}` }
      }
      const response = await api.post(`/custom-requests/admin/deposit-intents/${intent.id}/confirm`, {
        amount, bank_transaction_code: transactionCode.trim(),
        confirmation_key: confirmation.current.key,
      })
      const result = readConfirmedDeposit(response, intent.id)
      await onConfirmed?.(result)
    } catch (requestError) {
      setError(requestError.response?.data?.message || requestError.message || 'Không thể xác nhận tiền cọc. Vui lòng kiểm tra lại giao dịch.')
    } finally { setBusy(false) }
  }

  const isSimulation = intent.confirmation_source === 'simulation'
  const remaining = (() => { try { return formatVndCents(parseVndCents(intent.total_snapshot) - parseVndCents(intent.deposit_amount)) } catch { return 'Đang cập nhật' } })()
  return <section className={`quotation-card handmade-deposit-panel${intent.status === 'confirmed' ? ' handmade-deposit-panel--confirmed' : ''}`} aria-labelledby="admin-handmade-deposit-title">
    <div className="handmade-deposit-panel__heading">
      <div><span className="section-eyebrow">THÔNG TIN ĐẶT CỌC</span><h2 id="admin-handmade-deposit-title">Thanh toán tiền cọc</h2></div>
      <div className="handmade-deposit-badges">
        <span className={`handmade-deposit-status handmade-deposit-status--${intent.status}`}>{intent.status === 'confirmed' ? 'Đã xác nhận' : intent.status === 'cancelled' ? 'Đã hủy' : 'Chờ xác nhận'}</span>
        {isSimulation && <span className="handmade-deposit-demo-badge">Demo</span>}
      </div>
    </div>
    <dl className="handmade-deposit-admin-summary">
      <div><dt>Tiền hàng</dt><dd>{formatVnd(intent.subtotal_snapshot)}</dd></div>
      <div><dt>Phí vận chuyển</dt><dd>{formatVnd(intent.shipping_fee_snapshot)}</dd></div>
      <div><dt>{intent.status === 'confirmed' ? 'Tiền cọc đã xác nhận' : 'Tiền cọc cần xác nhận'}</dt><dd>{formatVnd(intent.deposit_amount)}</dd></div>
      {intent.status === 'confirmed' && <>
        <div><dt>Số tiền còn lại</dt><dd>{remaining}</dd></div>
        <div><dt>Thời gian xác nhận</dt><dd>{formatConfirmationTime(intent.confirmed_at)}</dd></div>
        {intent.confirmation_source === 'sepay' && <div><dt>Nguồn xác nhận</dt><dd>SePay · Mã giao dịch {intent.bank_transaction_code}</dd></div>}
      </>}
      <div><dt>Người nhận</dt><dd>{value(intent.recipient_name)} · {value(intent.recipient_phone)}</dd></div>
      <div><dt>Địa chỉ</dt><dd>{value(intent.shipping_address)}</dd></div>
    </dl>
    {intent.status === 'pending' && <>
      {error && <div className="alert alert-danger" role="alert">{error}</div>}
      <form className="handmade-deposit-form" onSubmit={confirm}>
        <label>Mã giao dịch ngân hàng<input className="form-control" required maxLength="120" value={transactionCode} onChange={(e) => setTransactionCode(e.target.value)} /></label>
        <label>Số tiền shop đã đối soát<input className="form-control" type="number" min="1" step="1" required value={amount} onChange={(e) => setAmountDraft({ intentId: String(intent.id), value: e.target.value })} /></label>
        <button className="btn btn-primary-custom handmade-deposit-form__wide" type="submit" disabled={busy}>{busy ? 'Đang xác nhận và tạo đơn…' : 'Xác nhận đã nhận cọc và tạo đơn'}</button>
      </form>
      <p className="handmade-deposit-disclaimer">Chỉ xác nhận sau khi đối chiếu giao dịch ngân hàng thực tế. Không xác nhận dựa trên ảnh QR hoặc thông báo của khách.</p>
    </>}
    {intent.status === 'confirmed' && <div className="handmade-deposit-success" role="status">
      <span className="handmade-deposit-success__icon" aria-hidden="true">✓</span>
      <div><strong>{isSimulation ? 'Đặt cọc thành công' : 'Đã xác nhận tiền cọc'}</strong>
        <p>{isSimulation ? 'Khoản cọc đã được xác nhận trong chế độ trình diễn.' : intent.confirmation_source === 'sepay' ? 'SePay đã xác nhận khoản cọc tự động.' : 'Khoản cọc đã được cửa hàng đối soát.'}</p>
        {isSimulation && <small className="handmade-deposit-demo-badge">Demo</small>}
        {intent.confirmation_source === 'sepay' && <small>SePay · Mã giao dịch {intent.bank_transaction_code}</small>}
        {intent.order_id && <a href={`/admin/orders/${intent.order_id}`}>Xem đơn hàng</a>}
      </div>
    </div>}
  </section>
}
