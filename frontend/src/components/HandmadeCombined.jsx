import { useEffect, useMemo, useState } from 'react'
import api from '../services/api'
import HandmadeFourStepProgress from './HandmadeFourStepProgress'
import './HandmadeCombined.css'

const origin = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace(/\/api\/?$/, '')

function money(value) {
  const text = String(value ?? '0').trim()
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) return '—'
  const [whole, fraction = ''] = text.split('.')
  return `${BigInt(whole).toLocaleString('vi-VN')},${fraction.padEnd(2, '0')} đ`
}

function asCents(value) {
  const text = String(value ?? '')
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
}

function formatCents(value) {
  if (value === null || value < 0n) return '—'
  return money(`${value / 100n}.${String(value % 100n).padStart(2, '0')}`)
}

export default function HandmadeCombined({ request, adminView, fallback, onMode }) {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [legacy, setLegacy] = useState(false)
  const [testOnly, setTestOnly] = useState(false)
  const [busy, setBusy] = useState(false)
  const [files, setFiles] = useState([])
  const [reason, setReason] = useState('')
  const [choice, setChoice] = useState('')
  const [delivery, setDelivery] = useState({ receiver_name: '', receiver_phone: '', shipping_address: '', accept_terms: false })
  const [price, setPrice] = useState({
    baseUnitPrice: '', additionalUnitCost: '0', additionalCostNote: '',
    quantity: String(request.quantity || 1), shippingFee: '0', completionDays: '7', note: '', expiresAt: '',
  })

  async function load() {
    const mode = await api.get('/custom-requests/combined-mode')
    setTestOnly(mode.data?.data?.testOnly === true)
    if (mode.data?.data?.enabled !== true) {
      setLegacy(true)
      onMode?.(false)
      return
    }
    try {
      const response = await api.get(`/custom-requests/v2/${request.id}/combined`)
      if (response.data.data.state.legacy) {
        setLegacy(true)
        onMode?.(false)
        return
      }
      setState(response.data.data.state)
      onMode?.(true)
    } catch (requestError) {
      if (['COMBINED_INITIAL_STATE_REQUIRED', 'EXISTING_WORKFLOW_NOT_CONVERTIBLE'].includes(requestError.response?.data?.code)) {
        setLegacy(true)
        onMode?.(false)
        return
      }
      throw requestError
    }
  }

  useEffect(() => {
    let alive = true
    setState(null)
    setLegacy(false)
    setError('')
    setDelivery({ receiver_name: '', receiver_phone: '', shipping_address: '', accept_terms: false })
    load().catch(requestError => {
      if (!alive) return
      setError(requestError.response?.data?.message || requestError.message)
      if (requestError.response?.status === 404) {
        setLegacy(true)
        onMode?.(false)
      }
    })
    return () => { alive = false }
  }, [request.id])

  const priceSummary = useMemo(() => {
    const base = asCents(price.baseUnitPrice)
    const extra = asCents(price.additionalUnitCost)
    const shipping = asCents(price.shippingFee)
    const quantity = Number(price.quantity)
    const completionDays = Number(price.completionDays)
    if (base === null || extra === null || shipping === null || base <= 0n || extra < 0n || shipping < 0n
      || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000
      || !Number.isSafeInteger(completionDays) || completionDays < 1 || completionDays > 365) {
      return { valid: false, subtotal: null, total: null, deposit: null, balance: null }
    }
    const subtotal = (base + extra) * BigInt(quantity)
    const total = subtotal + shipping
    // The backend rounds a 50% goods deposit to the nearest whole VND, half-up.
    const deposit = ((subtotal + 100n) / 200n) * 100n
    return { valid: true, subtotal, total, deposit, balance: total - deposit }
  }, [price])

  async function send(action) {
    if (busy || !state || String(state.requestId) !== String(request.id)) return
    setBusy(true)
    setError('')
    try {
      let data
      let url = `/custom-requests/v2/${request.id}/combined-${action}`
      const user = JSON.parse(localStorage.getItem('user') || 'null')
      const idempotencyKey = `COMBINED_UI_${user?.id}_${request.id}_${action}_${state.revision}`
      if (action === 'offer') {
        url = `/custom-requests/v2/admin/${request.id}/combined-offer`
        if (!files.length) throw new Error('Chọn ít nhất một ảnh mẫu thiết kế.')
        if (!priceSummary.valid) throw new Error('Nhập đơn giá, số lượng và phí vận chuyển hợp lệ.')
        if (asCents(price.additionalUnitCost) > 0n && !price.additionalCostNote.trim()) {
          throw new Error('Vui lòng giải thích khoản phụ phí.')
        }
        data = new FormData()
        data.append('expectedRevision', state.revision)
        data.append('pricing', JSON.stringify({
          ...price,
          quantity: Number(price.quantity),
          completionDays: Number(price.completionDays),
          expiresAt: price.expiresAt ? new Date(price.expiresAt).toISOString() : null,
        }))
        files.forEach(file => data.append('images', file))
      } else if (action === 'confirm') {
        data = { expectedRevision: state.revision, input: { offerVersion: state.offer.version, sampleId: choice, delivery } }
      } else {
        data = { expectedRevision: state.revision, input: { offerVersion: state.offer.version, reason } }
      }
      const response = await api.post(url, data, { headers: { 'Idempotency-Key': idempotencyKey } })
      setState(response.data.data.state)
      setFiles([])
      setReason('')
      setChoice('')
    } catch (requestError) {
      setError((requestError.response?.data?.code ? `${requestError.response.data.code}: ` : '')
        + (requestError.response?.data?.message || requestError.message))
    } finally {
      setBusy(false)
    }
  }

  if (legacy) return fallback
  if (!state || String(state.requestId) !== String(request.id)) {
    return <section className="order-detail-card"><p>{error || 'Đang kiểm tra quy trình Handmade…'}</p><button type="button" onClick={() => load().catch(e => setError(e.message))}>Tải lại</button></section>
  }

  const activeStep = state.phase === 'confirmed' ? 4 : state.phase === 'awaiting_confirmation' ? 3 : 2
  const phaseLabel = {
    awaiting_shop: 'Shop đang chuẩn bị mẫu và báo giá',
    awaiting_confirmation: 'Chờ bạn xác nhận hoặc yêu cầu chỉnh sửa',
    confirmed: 'Đã xác nhận · Đơn hàng đã được tạo',
  }[state.phase] || 'Đang xử lý yêu cầu'
  const expired = state.offer?.pricing.expiresAt && Date.parse(state.offer.pricing.expiresAt) <= Date.now()
  const history = Array.isArray(state.offerHistory) ? state.offerHistory : []

  return <section className={`order-detail-card handmade-combined ${adminView ? 'handmade-combined--admin' : ''}`}>
    <div className="handmade-combined__heading">
      <div><span className="section-eyebrow">{testOnly ? 'P1 · Môi trường thử nghiệm' : 'Quy trình Handmade'}</span>
        <h2>{adminView ? 'Mẫu thiết kế kèm báo giá' : 'Mẫu thiết kế và báo giá'}</h2>
        <p>{testOnly ? 'Mẫu shop tải lên để kiểm thử, không phải hình ảnh AI.' : 'Mẫu shop gửi cùng báo giá chính thức; đây không phải ảnh AI.'}</p>
      </div>
      {state.offer?.version && <span className="handmade-combined__version">Phiên bản {state.offer.version}</span>}
    </div>
    <p className="handmade-combined__phase" role="status">{phaseLabel}</p>
    <HandmadeFourStepProgress request={request} activeStep={activeStep} />
    {error && <p className="handmade-combined__alert" role="alert">{error}</p>}
    {state.reason && <div className="handmade-combined__revision"><strong>Phản hồi chỉnh sửa gần nhất</strong><p>{state.reason}</p></div>}

    {state.offer && <section className="handmade-combined__offer" aria-label="Đề xuất hiện tại">
      <div className="handmade-combined__offer-heading"><div><span className="section-eyebrow">Đề xuất hiện tại · Phiên bản {state.offer.version}</span>
        <h3>{state.offer.status === 'accepted' ? 'Khách đã xác nhận' : state.offer.status === 'revision_requested' ? 'Khách yêu cầu chỉnh sửa' : 'Đang chờ khách phản hồi'}</h3></div>
        {state.offer.sentAt && <time>{new Date(state.offer.sentAt).toLocaleString('vi-VN')}</time>}
      </div>
      <div className="handmade-combined__samples">{state.offer.samples.map(sample => <label className="handmade-combined__sample" key={sample.id}>
        <img src={origin + sample.imageUrl} alt={`Mẫu thiết kế phiên bản ${state.offer.version}`} loading="lazy" />
        {!adminView && state.phase === 'awaiting_confirmation' && <span><input type="radio" name="combined-sample" value={sample.id} checked={choice === sample.id} onChange={() => setChoice(sample.id)} /> Chọn mẫu này</span>}
      </label>)}</div>
      <div className="handmade-combined__quote-summary">
        <span>Đơn giá <strong>{money(state.offer.pricing.unitPrice)}</strong></span>
        <span>Số lượng <strong>{state.offer.pricing.quantity}</strong></span>
        <span>Thời gian <strong>{state.offer.pricing.completionDays} ngày</strong></span>
        <span>Phí vận chuyển <strong>{money(state.offer.pricing.shippingFee)}</strong></span>
        <span>Tổng báo giá <strong>{money(state.offer.pricing.total)}</strong></span>
        <span>Cọc dự kiến 50% tiền hàng <strong>{state.deposit ? money(state.deposit) : formatCents(((asCents(state.offer.pricing.subtotal) || 0n) + 100n) / 200n * 100n)}</strong></span>
      </div>
      {state.offer.pricing.note && <p className="handmade-combined__note"><strong>Ghi chú của shop:</strong> {state.offer.pricing.note}</p>}
      {state.offer.pricing.expiresAt && <p className="handmade-combined__expiry">Báo giá hết hạn: {new Date(state.offer.pricing.expiresAt).toLocaleString('vi-VN')}{expired ? ' · Đã hết hạn' : ''}</p>}
      {expired && <p className="handmade-combined__alert">Báo giá đã hết hạn; shop cần gửi phiên bản mới.</p>}
    </section>}

    <section className="handmade-combined__history" aria-label="Lịch sử phiên bản và góp ý">
      <h3>Lịch sử đề xuất và góp ý</h3>
      {history.length ? <ol>{history.map(item => <li key={`${item.version}-${item.sentAt || ''}`}>
        <strong>Phiên bản {item.version}</strong><span>{item.statusLabel || item.status || 'Đã gửi'}</span>
        {item.sentAt && <time>{new Date(item.sentAt).toLocaleString('vi-VN')}</time>}
        {item.reason && <p>Khách yêu cầu: {item.reason}</p>}
        {item.pricing?.total && <p>Tổng báo giá: {money(item.pricing.total)}</p>}
      </li>)}</ol> : <p>{state.reason ? 'Phản hồi chỉnh sửa gần nhất được lưu ở trên. API hiện tại chưa trả lịch sử đầy đủ các phiên bản cũ.' : 'API hiện tại chỉ trả phiên bản đề xuất đang hoạt động; chưa có dữ liệu lịch sử phiên bản để hiển thị.'}</p>}
    </section>

    {adminView && state.phase !== 'confirmed' && <form className="handmade-combined__form" onSubmit={event => { event.preventDefault(); send('offer') }}>
      <div><span className="section-eyebrow">Gửi một lần, khách nhận cả mẫu và báo giá</span><h3>{state.offer ? 'Gửi phiên bản đề xuất mới' : 'Tạo đề xuất đầu tiên'}</h3>
        <p>Chọn ảnh mẫu, nhập giá và thời gian hoàn thành. Khách chỉ xác nhận sau khi xem đủ thông tin.</p></div>
      <label className="handmade-combined__upload"><span>Ảnh mẫu thiết kế <em>(tối đa 3 ảnh, mỗi ảnh 5 MB)</em></span>
        <input key={state.revision} type="file" accept="image/png,image/jpeg,image/webp" multiple required onChange={event => {
          const selected = Array.from(event.target.files || [])
          if (selected.length > 3 || selected.some(file => file.size > 5 * 1024 * 1024)) {
            setError('Tối đa 3 ảnh, mỗi ảnh không quá 5 MB.')
            setFiles([])
          } else { setError(''); setFiles(selected) }
        }} />
      </label>
      <div className="handmade-combined__fields">
        <label>Đơn giá mỗi sản phẩm (đ)<input type="number" min="0.01" step="0.01" required value={price.baseUnitPrice} onChange={event => setPrice(current => ({ ...current, baseUnitPrice: event.target.value }))} /></label>
        <label>Số lượng<input type="number" min="1" max="10000" step="1" required value={price.quantity} onChange={event => setPrice(current => ({ ...current, quantity: event.target.value }))} /></label>
        <label>Thời gian hoàn thành (ngày)<input type="number" min="1" max="365" step="1" required value={price.completionDays} onChange={event => setPrice(current => ({ ...current, completionDays: event.target.value }))} /></label>
        <label>Phí vận chuyển (đ)<input type="number" min="0" step="0.01" required value={price.shippingFee} onChange={event => setPrice(current => ({ ...current, shippingFee: event.target.value }))} /></label>
        <label>Phụ phí mỗi sản phẩm (đ)<input type="number" min="0" step="0.01" value={price.additionalUnitCost} onChange={event => setPrice(current => ({ ...current, additionalUnitCost: event.target.value }))} /></label>
        <label>Giải thích phụ phí<textarea rows="2" value={price.additionalCostNote} onChange={event => setPrice(current => ({ ...current, additionalCostNote: event.target.value }))} /></label>
        <label className="handmade-combined__wide">Ghi chú cho khách<textarea rows="3" maxLength="2000" value={price.note} onChange={event => setPrice(current => ({ ...current, note: event.target.value }))} /></label>
        <label>Hạn báo giá<input type="datetime-local" value={price.expiresAt} onChange={event => setPrice(current => ({ ...current, expiresAt: event.target.value }))} /></label>
      </div>
      <div className="handmade-combined__totals" aria-live="polite">
        <div><span>Tiền hàng</span><strong>{formatCents(priceSummary.subtotal)}</strong></div>
        <div><span>Tổng gồm vận chuyển</span><strong>{formatCents(priceSummary.total)}</strong></div>
        <div><span>Cọc dự kiến · 50% tiền hàng</span><strong>{formatCents(priceSummary.deposit)}</strong></div>
        <small>Phần còn lại dự kiến: {formatCents(priceSummary.balance)} · cọc chỉ được ghi nhận khi admin xác nhận đã nhận tiền.</small>
      </div>
      <button className="btn btn-primary-custom handmade-combined__submit" disabled={busy || !priceSummary.valid || !files.length}>
        {busy ? 'Đang gửi…' : 'Gửi mẫu thiết kế kèm báo giá'}
      </button>
    </form>}

    {!adminView && state.phase === 'awaiting_confirmation' && <div className="handmade-combined__customer-actions">
      <fieldset disabled={busy}><legend>Thông tin giao hàng</legend>
        {[[ 'receiver_name', 'Tên người nhận', 150 ], [ 'receiver_phone', 'Số điện thoại', 30 ], [ 'shipping_address', 'Địa chỉ giao hàng', 1500 ]].map(([key, label, maxLength]) => <label key={key}>{label}
          <input required maxLength={maxLength} value={delivery[key]} onChange={event => setDelivery(current => ({ ...current, [key]: event.target.value }))} />
        </label>)}
        <label className="handmade-combined__terms"><input type="checkbox" checked={delivery.accept_terms} onChange={event => setDelivery(current => ({ ...current, accept_terms: event.target.checked }))} /> Tôi xác nhận mẫu, giá và thông tin nhận hàng.</label>
      </fieldset>
      <p className="handmade-combined__confirmation-note">Đơn hàng chỉ được tạo sau khi máy chủ xác nhận lựa chọn của bạn thành công.</p>
      <button className="btn btn-primary-custom" type="button" disabled={busy || !choice || expired || !delivery.accept_terms || !delivery.receiver_name.trim() || !delivery.receiver_phone.trim() || !delivery.shipping_address.trim()} onClick={() => send('confirm')}>{busy ? 'Đang xác nhận…' : 'Xác nhận mẫu thiết kế và báo giá'}</button>
      <form onSubmit={event => { event.preventDefault(); send('revision') }}><label>Phản hồi cần chỉnh sửa<textarea required maxLength="2000" value={reason} onChange={event => setReason(event.target.value)} placeholder="Mô tả nội dung cần chỉnh sửa" /></label><button className="btn btn-outline-custom" disabled={busy || !reason.trim()}>{busy ? 'Đang gửi…' : 'Yêu cầu chỉnh sửa'}</button></form>
    </div>}

    {state.orderId && <section className="handmade-combined__order"><h3>Đơn hàng đã tạo</h3><p>Đơn #{state.orderId} · <a href={(adminView ? '/admin/orders/' : '/orders/') + state.orderId}>Xem đơn hàng</a></p>
      {state.delivery && <p>Người nhận: {state.delivery.receiver_name} · {state.delivery.receiver_phone}<br />{state.delivery.shipping_address}</p>}
      <p>{state.payment?.status === 'paid' ? 'Đã thanh toán đủ.' : state.payment?.status === 'deposit_paid' ? 'Đã xác nhận cọc.' : 'Chưa thanh toán.'} Đã nhận: {money(state.payment?.collected || '0.00')}; còn lại: {money(state.payment?.remaining || state.offer.pricing.total)}.</p>
      <p>Cọc: {money(state.deposit)} · Phần còn lại sau cọc, gồm vận chuyển: {money(state.balance)}.</p>
    </section>}
  </section>
}
