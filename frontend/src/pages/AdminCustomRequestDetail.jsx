import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import ConfirmDialog from '../components/ConfirmDialog'
import DesignSamples from '../components/DesignSamples'
import RequestChat from '../components/RequestChat'
import HandmadeWorkflow from '../components/HandmadeWorkflow'
import HandmadeFourStepProgress from '../components/HandmadeFourStepProgress'
import { AdminHandmadeDepositPanel } from '../components/HandmadeDepositPanels'
import api from '../services/api'
import { isSelectedAiCustomRequestImage } from '../utils/customRequestImage'
import { formatVnd, formatVndCents, handmadeDepositCents, parseVndCents, vndCentsToDecimal } from '../utils/vndMoney'
import { readAdminDepositIntent } from '../utils/handmadeDepositFlow'
import './AdminCustomRequestDetail.css'

const API_ORIGIN = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace('/api', '')
const formatCurrency = formatVnd
const formatDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN') : 'Chưa có'
const getImageSrc = (url) => url?.startsWith('http') ? url : `${API_ORIGIN}${url}`
const centsOrNull = (value) => {
  if (value === undefined || value === null || value === '') return null
  try { return parseVndCents(value) } catch { return null }
}

function getPaymentSummary(order, quotation, intent) {
  const quantity = Number(quotation?.quantity || 0)
  const unitCents = centsOrNull(quotation?.unit_price)
  const derivedSubtotal = unitCents !== null && Number.isSafeInteger(quantity) && quantity > 0
    ? unitCents * BigInt(quantity)
    : null
  const subtotalCents = centsOrNull(order?.subtotal) ?? centsOrNull(intent?.subtotal_snapshot) ?? centsOrNull(quotation?.subtotal) ?? derivedSubtotal
  const shippingCents = centsOrNull(order?.shipping_fee) ?? centsOrNull(intent?.shipping_fee_snapshot) ?? centsOrNull(quotation?.shipping_fee)
  const totalCents = centsOrNull(order?.total_amount) ?? centsOrNull(intent?.total_snapshot) ?? centsOrNull(quotation?.total_amount)
    ?? (subtotalCents !== null && shippingCents !== null ? subtotalCents + shippingCents : null)
  const depositCents = centsOrNull(order?.deposit_amount) ?? centsOrNull(intent?.deposit_amount)
    ?? (subtotalCents !== null ? handmadeDepositCents(subtotalCents) : null)
  const paidCents = centsOrNull(order?.paid_amount) ?? (intent?.status === 'confirmed' ? depositCents : intent?.status === 'pending' ? 0n : null)
  const remainingCents = centsOrNull(order?.remaining_amount)
    ?? (totalCents !== null && paidCents !== null ? (totalCents > paidCents ? totalCents - paidCents : 0n) : null)
  const progress = totalCents && paidCents !== null && totalCents > 0n
    ? Math.min(100, Number((paidCents * 10000n) / totalCents) / 100)
    : null
  return { subtotalCents, shippingCents, totalCents, depositCents, paidCents, remainingCents, progress }
}

function LegacyQuotationHistory({ quotations = [] }) {
  return <section className="quotation-card legacy-combined-history-card">
    <h2>Lịch sử báo giá</h2>
    {quotations.length ? <ol className="legacy-combined-history-list">{quotations.map((quotation) => <li key={quotation.id}>
      <div><strong>{quotation.quotation_code}</strong><span>{quotation.status_label}</span></div>
      <p>Đơn giá {formatCurrency(quotation.unit_price)} × {quotation.quantity}; vận chuyển {formatCurrency(quotation.shipping_fee)}.</p>
      <p>Tổng {formatCurrency(quotation.total_amount)} · {formatDate(quotation.created_at)}</p>
      {quotation.adjustment_note && <blockquote>Khách yêu cầu: {quotation.adjustment_note}</blockquote>}
      {quotation.note && <small>Ghi chú: {quotation.note}</small>}
    </li>)}</ol> : <p>Chưa có báo giá trong lịch sử.</p>}
  </section>
}

function AdminRequestPaymentSummary({ request, intent, depositEnabled, onDepositConfirmed }) {
  const [loadedOrder, setLoadedOrder] = useState({ id: null, detail: null })
  useEffect(() => {
    let active = true
    api.get(`/orders/admin/${request.order.id}`)
      .then((response) => { if (active) setLoadedOrder({ id: request.order.id, detail: response.data?.data || null }) })
      .catch(() => { if (active) setLoadedOrder({ id: request.order.id, detail: null }) })
    return () => { active = false }
  }, [request.order.id])
  const orderDetail = loadedOrder.id === request.order.id ? loadedOrder.detail : null
  const order = orderDetail || request.order
  const summary = getPaymentSummary(order, request.quotation, intent)
  const payments = Array.isArray(orderDetail?.payments) ? orderDetail.payments : (intent?.status === 'confirmed' ? [{
    id: intent.id, payment_stage: 'deposit', payment_method: 'bank_transfer', amount: intent.deposit_amount,
    status_label: 'Đã xác nhận', bank_transaction_code: intent.bank_transaction_code,
    confirmation_source: intent.confirmation_source, confirmed_at: intent.confirmed_at,
  }] : [])
  const depositPayment = payments.find((payment) => payment.payment_stage === 'deposit')
  const depositStatus = order.deposit_paid || intent?.status === 'confirmed' || depositPayment?.status === 'paid'
    ? 'Đã xác nhận'
    : depositPayment?.status_label || (depositPayment?.status === 'pending' ? 'Chờ xác nhận' : intent?.status === 'pending' ? 'Chờ xác nhận' : 'Chưa có dữ liệu')
  const orderStatusNames = { pending: 'Chờ xử lý', confirmed: 'Đã xác nhận', processing: 'Đang thực hiện', shipped: 'Đang giao', delivered: 'Đã giao', completed: 'Hoàn thành', cancelled: 'Đã hủy' }
  const orderStatus = order.order_status_label || orderStatusNames[order.order_status] || String(order.order_status || 'Đã tạo').replaceAll('_', ' ')
  // The admin order endpoint returns payments newest-first (ORDER BY id DESC).
  const latestPaidPayment = payments.find((payment) => payment.status === 'paid' || payment.status_label === 'Đã thanh toán' || payment.paid_at)
  const hasMatchedSePayEvent = orderDetail?.sepay_events?.events?.some((event) => event.processing_status === 'matched')
  const source = latestPaidPayment?.confirmation_source === 'sepay' || intent?.confirmation_source === 'sepay' || (latestPaidPayment?.payment_method === 'bank_transfer' && hasMatchedSePayEvent) ? 'SePay tự động'
    : latestPaidPayment?.is_simulated_confirmation || intent?.confirmation_source === 'simulation' ? 'Chế độ mô phỏng'
      : latestPaidPayment?.payment_method === 'cod' ? 'Cửa hàng xác nhận thu COD'
        : latestPaidPayment?.confirmed_by ? 'Admin đối soát' : latestPaidPayment || intent?.status === 'confirmed' ? 'Đã xác nhận' : 'Chưa xác nhận'
  const transactionCode = latestPaidPayment?.bank_transaction_code || latestPaidPayment?.transaction_code || latestPaidPayment?.transaction_id || intent?.bank_transaction_code
  const confirmedAt = latestPaidPayment?.paid_at || latestPaidPayment?.confirmed_at || intent?.confirmed_at
  const paymentStatus = order.payment_status_label || (order.payment_status === 'paid' ? 'Đã thanh toán' : order.payment_status ? String(order.payment_status).replaceAll('_', ' ') : intent?.status === 'pending' ? 'Chờ xác nhận tiền cọc' : 'Chưa có dữ liệu xác nhận')
  return <section className="admin-request-payment-card" aria-labelledby="admin-request-payment-title">
    <header className="admin-request-payment-heading">
      <div><span className="admin-request-section-kicker">Đơn hàng Handmade</span><h2 id="admin-request-payment-title">Thông tin thanh toán</h2></div>
      <div className="admin-request-order-identifiers">
        <span><small>Mã đơn hàng</small><strong>{request.order.order_code}</strong></span>
        <span><small>Trạng thái đặt cọc</small><strong>{depositStatus}</strong></span>
        <span><small>Trạng thái tạo đơn hàng</small><strong>{orderStatus}</strong></span>
      </div>
    </header>

    <div className="admin-request-payment-totals">
      <div><span>Tổng thanh toán</span><strong className="is-total">{summary.totalCents !== null ? formatVndCents(summary.totalCents) : 'Chưa có dữ liệu'}</strong></div>
      <div><span>Tiền đã thanh toán</span><strong className="is-paid">{summary.paidCents !== null ? formatVndCents(summary.paidCents) : 'Chưa có dữ liệu'}</strong></div>
      <div><span>Số tiền còn lại</span><strong className="is-remaining">{summary.remainingCents !== null ? formatVndCents(summary.remainingCents) : 'Chưa có dữ liệu'}</strong></div>
    </div>

    <div className="admin-request-payment-progress-wrap">
      <div className="admin-request-payment-progress-label"><span>Tiến độ thanh toán</span><strong>{summary.progress === null ? 'Chưa đủ dữ liệu đối soát' : `${summary.progress}%`}</strong></div>
      {summary.progress !== null && <div className="admin-request-payment-progress" role="progressbar" aria-label="Tiến độ thanh toán" aria-valuemin="0" aria-valuemax="100" aria-valuenow={summary.progress}><span style={{ width: `${summary.progress}%` }} /></div>}
    </div>

    <div className="admin-request-payment-details">
      <section><h3>Chi tiết thanh toán</h3><dl>
        <div><dt>Tiền hàng</dt><dd>{summary.subtotalCents !== null ? formatVndCents(summary.subtotalCents) : 'Chưa có dữ liệu'}</dd></div>
        <div><dt>Phí vận chuyển</dt><dd>{summary.shippingCents !== null ? formatVndCents(summary.shippingCents) : 'Chưa có dữ liệu'}</dd></div>
        <div><dt>Tiền đặt cọc</dt><dd>{summary.depositCents !== null ? formatVndCents(summary.depositCents) : 'Chưa có dữ liệu'}</dd></div>
        {payments.length ? payments.map((payment) => <div key={payment.id}><dt>{payment.payment_stage === 'deposit' ? 'Đặt cọc đã ghi nhận' : payment.payment_stage === 'balance' ? 'Phần còn lại đã ghi nhận' : payment.payment_stage === 'full' ? 'Thanh toán đơn hàng' : 'Khoản thanh toán'} · {payment.method_label || (payment.payment_method === 'cod' ? 'COD' : 'Chuyển khoản')}</dt><dd>{formatCurrency(payment.amount)} · {payment.status_label || payment.status || 'Chưa rõ trạng thái'}</dd></div>)
          : <div><dt>Các khoản đã ghi nhận</dt><dd>{summary.paidCents === 0n ? 'Chưa ghi nhận khoản thanh toán' : 'Chưa có dữ liệu thanh toán'}</dd></div>}
        <div><dt>Số tiền còn lại</dt><dd>{summary.remainingCents !== null ? formatVndCents(summary.remainingCents) : 'Chưa có dữ liệu'}</dd></div>
      </dl></section>
      <section><h3>Thông tin giao dịch</h3><dl>
        <div><dt>Trạng thái thanh toán</dt><dd>{paymentStatus}</dd></div>
        <div><dt>Nguồn xác nhận</dt><dd>{source}</dd></div>
        <div><dt>Thời gian xác nhận</dt><dd>{confirmedAt ? new Date(confirmedAt).toLocaleString('vi-VN') : 'Chưa có'}</dd></div>
        <div><dt>Mã giao dịch</dt><dd>{transactionCode || 'Chưa có giao dịch được ghi nhận'}</dd></div>
      </dl></section>
    </div>

    {(order.recipient_name || order.receiver_name || intent?.recipient_name || order.recipient_phone || order.receiver_phone || intent?.recipient_phone || order.shipping_address || intent?.shipping_address) && <section className="admin-request-recipient-details">
      <h3>Thông tin nhận hàng</h3>
      <p><strong>{order.recipient_name || order.receiver_name || intent?.recipient_name || 'Chưa có tên người nhận'}</strong>{(order.recipient_phone || order.receiver_phone || intent?.recipient_phone) && <span> · {order.recipient_phone || order.receiver_phone || intent?.recipient_phone}</span>}</p>
      {(order.shipping_address || intent?.shipping_address) && <p>{order.shipping_address || intent?.shipping_address}</p>}
    </section>}

    {depositEnabled && intent?.status === 'pending' && <AdminHandmadeDepositPanel key={intent.id || request.id} intent={intent} onConfirmed={onDepositConfirmed} />}
    {(intent?.status === 'confirmed' || request.order.order_code) && <div className="admin-request-payment-success" role="status"><span aria-hidden="true">✓</span><p>{intent?.status === 'confirmed' ? 'Khoản đặt cọc đã được xác nhận.' : 'Đơn hàng Handmade đã được tạo.'}</p></div>}
    <Link className="btn btn-primary-custom admin-request-view-order" to={`/admin/orders/${request.order.id}`}>Xem đơn hàng</Link>
  </section>
}

function AdminCustomRequestDetail() {
  const { id } = useParams()
  const [request, setRequest] = useState(null)
  const [quotationForm, setQuotationForm] = useState({
    unit_price: '',
    quantity: '1',
    shipping_fee: '0',
    completion_days: '7',
    note: '',
  })
  const [legacyDesignImage, setLegacyDesignImage] = useState(null)
  const [legacyDesignSourceImageId, setLegacyDesignSourceImageId] = useState('')
  const [legacyDesignPreviewUrl, setLegacyDesignPreviewUrl] = useState('')
  const [lightboxImage, setLightboxImage] = useState(null)
  useEffect(() => {
    if (!legacyDesignImage) { setLegacyDesignPreviewUrl(''); return undefined }
    const previewUrl = URL.createObjectURL(legacyDesignImage)
    setLegacyDesignPreviewUrl(previewUrl)
    return () => URL.revokeObjectURL(previewUrl)
  }, [legacyDesignImage])
  useEffect(() => {
    if (!lightboxImage) return undefined
    const closeOnEscape = (event) => { if (event.key === 'Escape') setLightboxImage(null) }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [lightboxImage])
  const [orderFormOpen, setOrderFormOpen] = useState(false)
  const [isCreatingOrder, setIsCreatingOrder] = useState(false)
  const [orderForm, setOrderForm] = useState({ receiver_name: '', receiver_phone: '', shipping_address: '', note: '' })
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [isRejecting, setIsRejecting] = useState(false)
  const [combinedWorkflowActive, setCombinedWorkflowActive] = useState(null)
  const [legacyOfferReady, setLegacyOfferReady] = useState(null)
  const [isSendingLegacyOffer, setIsSendingLegacyOffer] = useState(false)
  const [legacyHistoryRefresh, setLegacyHistoryRefresh] = useState(0)
  const [depositFlow, setDepositFlow] = useState({ enabled: false, available: null, checking: false, intent: null, error: '' })

  const loadRequest = async () => {
    const response = await api.get(`/custom-requests/admin/${id}`)
    const data = response.data.data
    setRequest(data)
    setOrderForm((current) => ({
      ...current,
      receiver_name: current.receiver_name || data.customer_name || '',
      receiver_phone: current.receiver_phone || data.customer_phone || '',
    }))
    setQuotationForm((current) => ({
      ...current,
      quantity: String(data.quantity || 1),
    }))
  }

  useEffect(() => {
    setCombinedWorkflowActive(null)
    setLegacyOfferReady(null)
    loadRequest().catch((requestError) => {
      setError(requestError.response?.data?.message || 'Không thể tải chi tiết yêu cầu.')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => {
    let active = true
    const hasDepositIntent = request?.status === 'quotation_confirmed'
      || (request?.status === 'converted_to_order' && request.order)
    if (!request?.id || !hasDepositIntent) return () => { active = false }
    setDepositFlow((current) => current.intent && String(current.intent.custom_request_id) === String(request.id)
      ? { ...current, checking: true, error: '' }
      : { enabled: false, available: null, checking: true, intent: null, error: '' })
    let inFlight = false
    const refresh = async () => {
      if (!active || inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      try {
        const capability = await api.get(`/custom-requests/admin/${request.id}/deposit-intent-capability`)
        if (!active) return
        if (!capability.data?.data?.enabled) { setDepositFlow({ enabled: false, available: false, checking: false, intent: null, error: '' }); return }
        const current = await api.get(`/custom-requests/admin/${request.id}/deposit-intent`)
        const intent = readAdminDepositIntent(current, request.id)
        if (active) setDepositFlow({ enabled: true, available: true, checking: false, intent, error: '' })
        if (intent?.status === 'confirmed' && request.status !== 'converted_to_order') {
          const latest = await api.get(`/custom-requests/admin/${request.id}`)
          if (active) setRequest(latest.data.data)
        }
      } catch {
        if (active) setDepositFlow((current) => ({ ...current, checking: false,
          error: 'Không kiểm tra được trạng thái khoản cọc. Tải lại trang nếu trạng thái chưa cập nhật.' }))
      } finally { inFlight = false }
    }
    void refresh()
    const timer = window.setInterval(refresh, 20000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [request?.id, request?.status, request?.order])

  useEffect(() => {
    if (!request?.id || combinedWorkflowActive !== false) return undefined
    let alive = true
    setLegacyOfferReady(null)
    api.get(`/custom-requests/admin/${request.id}/combined-offer-capability`)
      .then(response => { if (alive) setLegacyOfferReady(response.data?.data || { enabled: false, combinedSchemaReady: false }) })
      .catch(requestError => { if (alive) setLegacyOfferReady({ enabled: false, authRequired: requestError.response?.status === 401, accessDenied: requestError.response?.status === 403 }) })
    return () => { alive = false }
  }, [request?.id, combinedWorkflowActive])

  const canCreateOrder = request?.status === 'quotation_confirmed' && request?.quotation?.status === 'confirmed' && !request?.order
  const canShowLegacyOffer = combinedWorkflowActive === false
    && legacyOfferReady?.enabled === true
    && !request?.order
    && ['accepted', 'discussing', 'need_more_info', 'designing', 'waiting_design_approval', 'revision_requested', 'design_approved', 'waiting_quotation', 'quotation_adjustment_requested'].includes(request?.status)

  const requestImageOptions = (Array.isArray(request?.images) ? request.images : []).filter((image) => image?.id && typeof image.image_url === 'string')
    .map((image) => ({ ...image, sourceLabel: isSelectedAiCustomRequestImage(image.image_url) ? 'Mẫu AI khách đã chọn' : 'Ảnh khách gửi' }))
  const defaultRequestImage = requestImageOptions.find((image) => image.sourceLabel === 'Mẫu AI khách đã chọn') || requestImageOptions[0] || null
  const selectedRequestImage = requestImageOptions.find((image) => String(image.id) === String(legacyDesignSourceImageId)) || defaultRequestImage

  const quotationAmounts = (() => {
    try {
      const unit = parseVndCents(quotationForm.unit_price || '0')
      const shipping = parseVndCents(quotationForm.shipping_fee || '0')
      const quantity = BigInt(quotationForm.quantity || '0')
      if (quantity < 1n || quantity > 10000n) return { subtotal: 0n, shipping, total: 0n, deposit: 0n }
      const subtotal = unit * quantity
      const total = subtotal + shipping
      return { subtotal, shipping, total, deposit: handmadeDepositCents(subtotal) }
    } catch {
      return { subtotal: 0n, shipping: 0n, total: 0n, deposit: 0n }
    }
  })()

  const legacyOfferValid = (() => {
    let unitCents
    let shippingCents
    try {
      unitCents = parseVndCents(quotationForm.unit_price)
      shippingCents = parseVndCents(quotationForm.shipping_fee || '0')
    } catch { return false }
    const quantity = Number(quotationForm.quantity)
    const days = Number(quotationForm.completion_days)
    return Boolean(legacyDesignImage || selectedRequestImage)
      && unitCents > 0n
      && Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 10000
      && shippingCents >= 0n
      && Number.isSafeInteger(days) && days >= 1 && days <= 365
  })()

  const updateRequest = async (status = null) => {
    setError('')
    setMessage('')

    try {
      const payload = {}

      if (status) {
        payload.status = status
      }

      const response = await api.patch(`/custom-requests/admin/${id}`, payload)
      setRequest(response.data.data)
      setMessage('Cập nhật yêu cầu thành công.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể cập nhật yêu cầu.')
    }
  }

  const rejectRequest = async () => {
    const reason = rejectReason.trim()

    if (!reason) {
      setError('Vui lòng nhập lý do từ chối yêu cầu.')
      return
    }

    setError('')
    setMessage('')
    setIsRejecting(true)

    try {
      const response = await api.patch(`/custom-requests/admin/${id}/reject`, {
        reason,
      })
      setRequest(response.data.data)
      setRejectOpen(false)
      setRejectReason('')
      setMessage('Đã từ chối yêu cầu Handmade.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể từ chối yêu cầu.')
    } finally {
      setIsRejecting(false)
    }
  }

  const handleQuotationChange = (event) => {
    const { name, value } = event.target
    setQuotationForm((current) => ({ ...current, [name]: value }))
  }


  const handleOrderFormChange = (event) => {
    const { name, value } = event.target
    setOrderForm((current) => ({ ...current, [name]: value }))
  }

  const handleLegacyOfferImage = (event) => {
    const file = event.target.files?.[0] || null
    if (file && (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024)) {
      setLegacyDesignImage(null)
      event.target.value = ''
      setError('Ảnh mẫu chỉ nhận JPG, PNG, WEBP và tối đa 5 MB.')
      return
    }
    setError('')
    setLegacyDesignImage(file)
  }

  const selectLegacyRequestImage = (imageId) => {
    setLegacyDesignImage(null)
    setLegacyDesignSourceImageId(String(imageId || ''))
    setError('')
  }

  const useInitialLegacyRequestImage = () => {
    setLegacyDesignImage(null)
    setLegacyDesignSourceImageId(String(defaultRequestImage?.id || ''))
    setError('')
  }

  const submitLegacyCombinedOffer = async (event) => {
    event.preventDefault()
    if (!legacyOfferReady?.enabled || !legacyOfferValid || isSendingLegacyOffer) return
    setError('')
    setMessage('')
    const payload = new FormData()
    if (legacyDesignImage) payload.append('image', legacyDesignImage)
    else if (selectedRequestImage) payload.append('reference_image_id', String(selectedRequestImage.id))
    payload.append('unit_price', vndCentsToDecimal(parseVndCents(quotationForm.unit_price)))
    payload.append('quantity', quotationForm.quantity)
    payload.append('shipping_fee', vndCentsToDecimal(parseVndCents(quotationForm.shipping_fee || '0')))
    payload.append('completion_days', quotationForm.completion_days)
    payload.append('note', quotationForm.note)
    setIsSendingLegacyOffer(true)
    try {
      const response = await api.post(`/custom-requests/admin/${id}/combined-offer`, payload)
      const saved = response.data?.data
      const sample = saved?.sample
      const quotation = saved?.quotation
      const expectedImageUrl = legacyDesignImage
        ? (typeof sample?.image_url === 'string' && sample.image_url.startsWith('/uploads/design-samples/'))
        : sample?.image_url === selectedRequestImage?.image_url
      const confirmedTogether = response.status === 201
        && response.data?.success === true
        && String(saved?.request_id) === String(id)
        && Boolean(sample?.id)
        && expectedImageUrl
        && sample.status === 'pending'
        && Boolean(quotation?.id)
        && String(quotation.design_sample_id) === String(sample.id)
        && quotation.status === 'sent'
      if (!confirmedTogether) throw Object.assign(new Error('Máy chủ chưa xác nhận đã lưu cùng lúc ảnh mẫu và báo giá. Hãy tải lại trang để kiểm tra trước khi gửi lại.'), { code: 'COMBINED_OFFER_UNCONFIRMED' })
      await loadRequest()
      setLegacyHistoryRefresh(value => value + 1)
      setLegacyDesignImage(null)
      setMessage(`Đã gửi mẫu thiết kế và báo giá ${quotation.quotation_code || ''}.`)
    } catch (requestError) {
      setError(requestError.response?.data?.message || (requestError.code === 'COMBINED_OFFER_UNCONFIRMED' ? requestError.message : 'Không thể gửi đề xuất kết hợp.'))
    } finally {
      setIsSendingLegacyOffer(false)
    }
  }

  const createCustomRequestOrder = async (event) => {
    event.preventDefault()
    setError('')
    setMessage('')
    setIsCreatingOrder(true)

    try {
      const response = await api.post(`/custom-requests/admin/${id}/create-order`, orderForm)
      setRequest((current) => ({
        ...current,
        status: 'converted_to_order',
        status_label: 'Đã chuyển thành đơn hàng',
        order: response.data.data,
      }))
      setOrderFormOpen(false)
      setMessage(`Đã tạo đơn hàng thành công: ${response.data.data.order_code}`)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể tạo đơn hàng.')
    } finally {
      setIsCreatingOrder(false)
    }
  }
  return (
    <section className={`admin-page admin-custom-request-detail-page${request?.order ? ' has-order' : ''}`}>
      {error && <div className="alert alert-danger">{error}</div>}
      {message && <div className="alert alert-success">{message}</div>}

      {request && <>
        <header className="admin-request-detail-heading">
          <div className="admin-request-heading-topline">
            <Link className="text-action" to="/admin/custom-requests">← Quay lại danh sách</Link>
            <span className="admin-request-code-pill">{request.request_code}</span>
            <time dateTime={request.created_at}>Gửi ngày {formatDate(request.created_at)}</time>
          </div>
          <h1>Chi tiết yêu cầu đặt riêng</h1>
          <aside className="admin-request-current-status">
            <span>Trạng thái</span><strong>{request.status_label}</strong>
          </aside>
        </header>

        <HandmadeFourStepProgress
          request={request}
          activeStep={request.status === 'need_more_info' ? 2 : undefined}
          heading="Tiến trình xử lý"
          steps={['Tiếp nhận yêu cầu', 'Thiết kế và báo giá', 'Khách hàng xác nhận', 'Đặt cọc và tạo đơn']}
          showCheckOnCompleted
        />

        <section className="admin-request-overview-card" aria-labelledby="admin-request-overview-title">
          <div className="admin-request-overview-gallery">
            <div className="admin-request-section-heading">
              <h2>Ảnh tham khảo</h2><span>{request.images?.length || 0} ảnh</span>
            </div>
            {request.images?.length > 0 ? (
              <div className="admin-request-reference-gallery">
                {request.images.map((image) => {
                  const isSelectedAiImage = isSelectedAiCustomRequestImage(image.image_url)
                  const label = isSelectedAiImage ? 'Mẫu AI khách đã chọn' : 'Ảnh tham khảo'
                  return <a href={getImageSrc(image.image_url)} target="_blank" rel="noreferrer" key={image.id} aria-label={`Mở ${label.toLowerCase()} của ${request.title || request.request_code}`}>
                    <img src={getImageSrc(image.image_url)} alt={`${label} khách gửi`} loading="lazy" />
                    <span>{label}</span>
                  </a>
                })}
              </div>
            ) : <p className="admin-request-no-images">Khách chưa gửi ảnh tham khảo hoặc mẫu AI.</p>}
          </div>

          <div className="admin-request-overview-content">
            <span className="admin-request-section-kicker">Thông tin khách gửi</span>
            <h2 id="admin-request-overview-title">{request.title?.trim() || 'Yêu cầu đặt làm'}</h2>
            {request.description?.trim() && request.description.trim().toLocaleLowerCase('vi') !== String(request.title || '').trim().toLocaleLowerCase('vi') && (
              <div className="admin-request-description"><span>Mô tả yêu cầu</span><p>{request.description}</p></div>
            )}
            <dl className="admin-request-spec-grid">
              <div><dt>Loại sản phẩm</dt><dd>{request.product_type || 'Chưa cung cấp'}</dd></div>
              <div><dt>Màu sắc</dt><dd>{request.color || 'Chưa cung cấp'}</dd></div>
              <div><dt>Kích thước</dt><dd>{request.size || 'Chưa cung cấp'}</dd></div>
              <div><dt>Số lượng</dt><dd>{request.quantity || '—'}</dd></div>
              <div><dt>Ngân sách dự kiến</dt><dd>{formatCurrency(request.expected_budget)}</dd></div>
              <div><dt>Ngày mong muốn</dt><dd>{formatDate(request.desired_date)}</dd></div>
            </dl>
            {request.cancel_reason && <div className="request-close-note"><strong>Khách hủy yêu cầu</strong><p>{request.cancel_reason}</p><small>{formatDate(request.cancelled_at)}</small></div>}
            {request.reject_reason && <div className="request-close-note request-close-note--danger"><strong>Lý do từ chối</strong><p>{request.reject_reason}</p><small>{formatDate(request.rejected_at)}</small></div>}
          </div>
        </section>

        <section className="admin-request-contact-card" aria-label="Thông tin liên hệ khách hàng">
          <strong className="admin-request-contact-name">{request.customer_name || 'Khách hàng'}</strong>
          {request.customer_phone ? <a href={`tel:${request.customer_phone}`}><small>Số điện thoại</small><strong>{request.customer_phone}</strong></a> : <span className="admin-request-contact-missing">Chưa có số điện thoại</span>}
          {request.customer_email ? <a href={`mailto:${request.customer_email}`}><small>Email</small><strong>{request.customer_email}</strong></a> : <span className="admin-request-contact-missing">Chưa có email</span>}
        </section>

        {request.status === 'pending' ? (
          <section className="admin-request-action-card admin-request-intake-card">
            <div><h2>Xử lý yêu cầu</h2><p>Tiếp nhận yêu cầu để tiến hành thiết kế và báo giá cho khách hàng.</p></div>
            <div className="admin-request-actions admin-request-intake-actions">
              <button className="btn btn-primary-custom" type="button" onClick={() => updateRequest('accepted')}>Tiếp nhận</button>
              <button className="btn btn-danger-soft" type="button" onClick={() => setRejectOpen(true)}>Từ chối</button>
            </div>
          </section>
        ) : <>
          <HandmadeWorkflow request={request} adminView onChanged={loadRequest} onReady={setCombinedWorkflowActive} />

          {request.order && <AdminRequestPaymentSummary request={request} intent={depositFlow.intent} depositEnabled={depositFlow.enabled} onDepositConfirmed={async (result) => {
            setDepositFlow({ enabled: true, available: true, checking: false, intent: result.intent, error: '' })
            await loadRequest()
            setMessage('Đã xác nhận khoản đặt cọc theo thông tin đối soát.')
          }} />}

          {!request.order && combinedWorkflowActive === false && <div className="admin-request-workflow-grid">
            {canCreateOrder && depositFlow.checking ? <p role="status">Đang kiểm tra khả năng thanh toán cọc…</p>
              : canCreateOrder && depositFlow.enabled ? <AdminHandmadeDepositPanel key={depositFlow.intent?.id || request.id} intent={depositFlow.intent} onConfirmed={(result) => {
                setDepositFlow({ enabled: true, available: true, checking: false, intent: result.intent, error: '' })
                setRequest((current) => ({ ...current, status: 'converted_to_order', status_label: 'Đã chuyển thành đơn hàng', order: result.order }))
                setMessage(`Đã xác nhận tiền cọc và tạo đơn ${result.order?.order_code || ''}.`)
              }} />
                : canCreateOrder && depositFlow.available === null ? <p className="alert alert-warning" role="alert">{depositFlow.error || 'Chưa xác định được trạng thái thanh toán cọc. Tải lại trang trước khi tiếp tục.'}</p>
                  : canCreateOrder && depositFlow.available === false ? <section className="custom-order-card admin-request-order-card">
                    <span className="section-eyebrow">Tạo đơn hàng</span><h2>Khách hàng đã xác nhận báo giá</h2>
                    <p>Tổng giá trị: <strong>{formatCurrency(request.quotation.total_amount)}</strong></p>
                    <p>Khách cần đặt cọc 50% tiền hàng: <strong>{formatCurrency(Math.round(Number(request.quotation.unit_price || 0) * Number(request.quotation.quantity || 0) * 0.5))}</strong></p>
                    {!orderFormOpen ? <button className="btn btn-primary-custom" type="button" onClick={() => setOrderFormOpen(true)}>Tạo đơn hàng</button> : <form className="quotation-form" onSubmit={createCustomRequestOrder}>
                      <div className="row g-3">
                        <div className="col-md-6"><label className="form-label" htmlFor="receiver_name">Người nhận</label><input className="form-control" id="receiver_name" name="receiver_name" value={orderForm.receiver_name} onChange={handleOrderFormChange} required /></div>
                        <div className="col-md-6"><label className="form-label" htmlFor="receiver_phone">Số điện thoại</label><input className="form-control" id="receiver_phone" name="receiver_phone" value={orderForm.receiver_phone} onChange={handleOrderFormChange} required /></div>
                        <div className="col-12"><label className="form-label" htmlFor="shipping_address">Địa chỉ giao hàng</label><textarea className="form-control" id="shipping_address" name="shipping_address" rows="3" value={orderForm.shipping_address} onChange={handleOrderFormChange} required /></div>
                        <div className="col-md-6"><label className="form-label" htmlFor="payment_method">Thanh toán</label><select className="form-select" id="payment_method" name="payment_method" value="bank_transfer" disabled><option value="bank_transfer">Chuyển khoản cọc 50% tiền hàng</option></select></div>
                        <div className="col-md-6"><label className="form-label" htmlFor="order_note">Ghi chú</label><input className="form-control" id="order_note" name="note" value={orderForm.note} onChange={handleOrderFormChange} /></div>
                      </div>
                      <div className="quotation-form__footer"><button className="btn btn-outline-custom" type="button" onClick={() => setOrderFormOpen(false)} disabled={isCreatingOrder}>Hủy</button><button className="btn btn-primary-custom" type="submit" disabled={isCreatingOrder}>{isCreatingOrder ? 'Đang tạo...' : 'Tạo đơn hàng'}</button></div>
                    </form>}</section> : null}
          </div>}

          {canShowLegacyOffer && (
            <section className="legacy-combined-offer-card admin-request-offer-card admin-request-design-quotation" aria-labelledby="legacy-combined-offer-title">
              <div className="admin-request-offer-heading"><div><h2 id="legacy-combined-offer-title">Thiết kế và báo giá</h2></div></div>
              {request.quotation?.adjustment_note && <div className="quotation-note quotation-note--adjustment"><strong>Phản hồi báo giá gần nhất của khách</strong><p>{request.quotation.adjustment_note}</p></div>}
              <form className="legacy-combined-offer-form" onSubmit={submitLegacyCombinedOffer}>
                <div className="legacy-combined-offer-layout">
                  <div className="legacy-combined-offer-design">
                    <h3>Mẫu thực hiện</h3>
                    <div className="admin-request-design-source-options" role="radiogroup" aria-label="Chọn mẫu thực hiện">
                      {requestImageOptions.map((image) => {
                        const inputId = `legacy-design-source-${image.id}`
                        const imageSrc = getImageSrc(image.image_url)
                        const isSelected = !legacyDesignImage && String(selectedRequestImage?.id) === String(image.id)
                        const sourceLabel = image.sourceLabel
                        return <div className={`admin-request-design-source-option${isSelected ? ' is-selected' : ''}`} key={image.id}>
                          <input className="admin-request-design-source-radio" id={inputId} type="radio" name="legacy-design-source" value={image.id} checked={isSelected} onChange={() => selectLegacyRequestImage(image.id)} />
                          <label htmlFor={inputId} className="admin-request-design-source-choice">
                            <span className="admin-request-design-source-image"><img src={imageSrc} alt="" /></span>
                            <span className="admin-request-design-source-caption">{sourceLabel}</span>
                          </label>
                          <button className="admin-request-design-zoom" type="button" aria-label={`Xem ảnh lớn: ${sourceLabel}`} title="Xem ảnh lớn" onClick={() => setLightboxImage({ src: imageSrc, alt: sourceLabel })}>
                            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.2" /><path d="m15.3 15.3 4.2 4.2M10.8 8v5.6M8 10.8h5.6" /></svg>
                          </button>
                          {isSelected && <span className="admin-request-design-selected-mark" aria-label="Đang chọn">✓</span>}
                        </div>
                      })}
                      {legacyDesignImage && <div className="admin-request-design-source-option is-selected">
                        <div className="admin-request-design-source-choice">
                          <span className="admin-request-design-source-image"><img src={legacyDesignPreviewUrl} alt="" /></span>
                          <span className="admin-request-design-source-caption">Mẫu thay thế</span>
                        </div>
                        <button className="admin-request-design-zoom" type="button" aria-label="Xem ảnh mẫu thay thế cỡ lớn" title="Xem ảnh lớn" onClick={() => setLightboxImage({ src: legacyDesignPreviewUrl, alt: 'Mẫu thay thế' })}>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.2" /><path d="m15.3 15.3 4.2 4.2M10.8 8v5.6M8 10.8h5.6" /></svg>
                        </button>
                        <span className="admin-request-design-selected-mark" aria-label="Đang chọn">✓</span>
                      </div>}
                      {!requestImageOptions.length && !legacyDesignImage && <div className="admin-request-design-empty"><strong>Khách chưa gửi ảnh mẫu</strong><span>Tải mẫu thiết kế lên trước khi gửi báo giá.</span></div>}
                    </div>
                    <div className="admin-request-design-source-actions">
                      <label className="admin-request-design-upload-button" htmlFor="legacy-design-replacement-upload">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 14.5V19h14v-4.5" /></svg>
                        <span>{legacyDesignImage ? 'Đổi mẫu thay thế' : 'Tải mẫu thay thế'}</span>
                        <input id="legacy-design-replacement-upload" type="file" accept="image/jpeg,image/png,image/webp" onChange={handleLegacyOfferImage} />
                      </label>
                      {defaultRequestImage && (legacyDesignImage || String(selectedRequestImage?.id) !== String(defaultRequestImage.id)) && <button className="admin-request-design-reset" type="button" onClick={useInitialLegacyRequestImage}>Dùng mẫu ban đầu</button>}
                    </div>
                    <small className="admin-request-design-hint">JPG, PNG hoặc WEBP · tối đa 5 MB</small>
                  </div>
                  <div className="legacy-combined-offer-pricing">
                    <h3>Thông tin báo giá</h3>
                    <div className="legacy-combined-offer-fields">
                      <label>Đơn giá (đ)<input type="text" inputMode="decimal" placeholder="400.000" name="unit_price" value={quotationForm.unit_price} onChange={handleQuotationChange} required /></label>
                      <label>Số lượng<input type="number" min="1" max="10000" step="1" name="quantity" value={quotationForm.quantity} onChange={handleQuotationChange} required /></label>
                      <label>Phí vận chuyển (đ)<input type="text" inputMode="decimal" placeholder="30.000" name="shipping_fee" value={quotationForm.shipping_fee} onChange={handleQuotationChange} required /></label>
                      <label>Thời gian hoàn thành dự kiến (ngày)<input type="number" min="1" max="365" step="1" name="completion_days" value={quotationForm.completion_days} onChange={handleQuotationChange} required /></label>
                    </div>
                    <div className="legacy-combined-offer-totals"><div><span>Tiền hàng</span><strong>{formatVndCents(quotationAmounts.subtotal)}</strong></div><div><span>Phí vận chuyển</span><strong>{formatVndCents(quotationAmounts.shipping)}</strong></div><div className="is-total"><span>Tổng thanh toán</span><strong>{formatVndCents(quotationAmounts.total)}</strong></div><div><span>Đặt cọc 50% tiền hàng</span><strong>{formatVndCents(quotationAmounts.deposit)}</strong></div></div>
                  </div>
                </div>
                <label className="admin-request-design-note">Ghi chú cho khách hàng<textarea rows="3" maxLength="2000" name="note" value={quotationForm.note} onChange={handleQuotationChange} placeholder="Lưu ý về mẫu thực hiện hoặc báo giá" /></label>
                <div className="admin-request-quotation-footer">
                  <p aria-live="polite">Mẫu đang chọn: <strong>{legacyDesignImage ? 'Mẫu thay thế' : selectedRequestImage?.sourceLabel || 'Chưa có mẫu'}</strong></p>
                  <button className="btn btn-primary-custom admin-request-send-quotation" type="submit" disabled={!legacyOfferValid || isSendingLegacyOffer}>{isSendingLegacyOffer ? 'Đang gửi...' : 'Gửi báo giá'}</button>
                </div>
              </form>
            </section>
          )}

          <details className="admin-request-history">
            <summary>Lịch sử mẫu, báo giá và trao đổi</summary>
            <div className="admin-request-history-grid">
              {combinedWorkflowActive === false && <><DesignSamples requestId={request.id} requestStatus={request.status} adminView hideAdminUpload heading="Lịch sử mẫu thiết kế" refreshKey={legacyHistoryRefresh} onChanged={loadRequest} /><LegacyQuotationHistory quotations={request.quotation_history || []} /></>}
              <RequestChat requestId={request.id} title="Trao đổi với khách hàng" adminView compactWhenEmpty onMessageSent={loadRequest} />
        </div>
          </details>
        </>}

        <ConfirmDialog open={rejectOpen && request.status === 'pending'} title="Từ chối yêu cầu này?" message="Yêu cầu sẽ kết thúc ở trạng thái đã từ chối. Lịch sử trao đổi, ảnh tham khảo và báo giá vẫn được giữ lại." confirmLabel="Từ chối yêu cầu" tone="danger" isLoading={isRejecting} reasonLabel="Lý do từ chối *" reasonPlaceholder="Ví dụ: Shop chưa nhận mẫu này vì thời gian hoàn thiện không phù hợp." reasonValue={rejectReason} reasonRequired onReasonChange={setRejectReason} onCancel={() => { setRejectOpen(false); setRejectReason('') }} onConfirm={rejectRequest} />
        {lightboxImage && <div className="admin-request-image-lightbox" role="dialog" aria-modal="true" aria-label="Xem ảnh mẫu thiết kế" onClick={() => setLightboxImage(null)}>
          <button type="button" className="admin-request-image-lightbox-close" aria-label="Đóng ảnh lớn" onClick={() => setLightboxImage(null)}>×</button>
          <img src={lightboxImage.src} alt={lightboxImage.alt} onClick={(event) => event.stopPropagation()} />
        </div>}
      </>}
    </section>
  )
}

export default AdminCustomRequestDetail

