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

function AdminCustomRequestDetail() {
  const { id } = useParams()
  const [request, setRequest] = useState(null)
  const [adminNote, setAdminNote] = useState('')
  const [quotationForm, setQuotationForm] = useState({
    unit_price: '',
    quantity: '1',
    shipping_fee: '0',
    completion_days: '7',
    note: '',
  })
  const [legacyDesignImage, setLegacyDesignImage] = useState(null)
  const [legacyDesignPreviewUrl, setLegacyDesignPreviewUrl] = useState('')
  useEffect(() => {
    if (!legacyDesignImage) { setLegacyDesignPreviewUrl(''); return undefined }
    const previewUrl = URL.createObjectURL(legacyDesignImage)
    setLegacyDesignPreviewUrl(previewUrl)
    return () => URL.revokeObjectURL(previewUrl)
  }, [legacyDesignImage])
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
    setAdminNote(data.admin_note || '')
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

  const quotationAmounts = (() => {
    try {
      const unit = parseVndCents(quotationForm.unit_price || '0')
      const shipping = parseVndCents(quotationForm.shipping_fee || '0')
      const quantity = BigInt(quotationForm.quantity || '0')
      if (quantity < 1n || quantity > 10000n) return { subtotal: 0n, total: 0n, deposit: 0n }
      const subtotal = unit * quantity
      const total = subtotal + shipping
      return { subtotal, total, deposit: handmadeDepositCents(subtotal) }
    } catch {
      return { subtotal: 0n, total: 0n, deposit: 0n }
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
    return Boolean(legacyDesignImage)
      && unitCents > 0n
      && Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 10000
      && shippingCents >= 0n
      && Number.isSafeInteger(days) && days >= 1 && days <= 365
  })()

  const updateRequest = async (status = null) => {
    setError('')
    setMessage('')

    try {
      const payload = { admin_note: adminNote }

      if (status) {
        payload.status = status
      }

      const response = await api.patch(`/custom-requests/admin/${id}`, payload)
      setRequest(response.data.data)
      setAdminNote(response.data.data.admin_note || '')
      setMessage('Cập nhật yêu cầu thành công.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể cập nhật yêu cầu.')
    }
  }

  const saveNote = async () => {
    await updateRequest()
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
        admin_note: adminNote,
      })
      setRequest(response.data.data)
      setAdminNote(response.data.data.admin_note || '')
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

  const submitLegacyCombinedOffer = async (event) => {
    event.preventDefault()
    if (!legacyOfferReady?.enabled || !legacyOfferValid || isSendingLegacyOffer) return
    setError('')
    setMessage('')
    const payload = new FormData()
    payload.append('image', legacyDesignImage)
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
      const confirmedTogether = response.status === 201
        && response.data?.success === true
        && String(saved?.request_id) === String(id)
        && Boolean(sample?.id)
        && typeof sample.image_url === 'string'
        && sample.image_url.startsWith('/uploads/design-samples/')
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
    <section className="admin-page admin-custom-request-detail-page">
        {error && <div className="alert alert-danger">{error}</div>}
        {message && <div className="alert alert-success">{message}</div>}

        {request && (
          <>
            <header className="admin-heading admin-request-detail-heading">
              <div className="admin-request-heading-main">
                <div className="admin-request-heading-topline">
                  <Link className="text-action" to="/admin/custom-requests"><span aria-hidden="true">←</span> Danh sách yêu cầu</Link>
                  <span className="admin-request-code-pill">{request.request_code}</span>
                </div>
                <span className="section-eyebrow">CHI TIẾT YÊU CẦU HANDMADE</span>
                <h1>{request.title || request.request_code}</h1>
                <p className="admin-request-customer-line"><strong>{request.customer_name || 'Khách hàng'}</strong><span>{request.customer_email}</span><span>{request.customer_phone || 'Chưa có SĐT'}</span></p>
              </div>
              <aside className="admin-request-current-status">
                <span>TRẠNG THÁI HIỆN TẠI</span>
                <strong>{request.status_label}</strong>
                <small>Gửi ngày {formatDate(request.created_at)}</small>
              </aside>
            </header>

            <HandmadeFourStepProgress request={request} heading="Tiến trình yêu cầu" />

            <div className="admin-request-detail-grid">
              <div className="order-detail-card admin-request-main-card">
                <div className="admin-request-content-heading">
                  <span className="admin-request-content-icon" aria-hidden="true">✦</span>
                  <div><span className="section-eyebrow">NỘI DUNG KHÁCH GỬI</span><h2>{request.title || request.product_type}</h2></div>
                </div>
                {request.description?.trim() && request.description.trim().toLocaleLowerCase('vi') !== String(request.title || '').trim().toLocaleLowerCase('vi') && (
                  <div className="admin-request-idea-note"><span>Mô tả ý tưởng</span><p>{request.description}</p></div>
                )}
                <div className="admin-request-specs-heading"><strong>Thông tin sản phẩm</strong><span>Chi tiết yêu cầu</span></div>
                <div className="admin-request-spec-grid">
                  <div><span>Loại sản phẩm</span><strong>{request.product_type || 'Chưa cung cấp'}</strong></div>
                  <div><span>Màu sắc</span><strong>{request.color || 'Chưa cung cấp'}</strong></div>
                  <div><span>Kích thước</span><strong>{request.size || 'Chưa cung cấp'}</strong></div>
                  <div><span>Số lượng</span><strong>{request.quantity || '—'}</strong></div>
                  <div className="is-highlight"><span>Ngân sách dự kiến</span><strong>{formatCurrency(request.expected_budget)}</strong></div>
                  <div><span>Ngày mong muốn</span><strong>{formatDate(request.desired_date)}</strong></div>
                  <div><span>Ngày gửi yêu cầu</span><strong>{formatDate(request.created_at)}</strong></div>
                </div>

                {request.cancel_reason && (
                  <div className="request-close-note">
                    <strong>Khách hủy yêu cầu</strong>
                    <p>{request.cancel_reason}</p>
                    <small>{formatDate(request.cancelled_at)}</small>
                  </div>
                )}

                {request.reject_reason && (
                  <div className="request-close-note request-close-note--danger">
                    <strong>Lý do từ chối</strong>
                    <p>{request.reject_reason}</p>
                    <small>{formatDate(request.rejected_at)}</small>
                  </div>
                )}

                <div className="admin-request-reference-heading">
                  <div><span className="section-eyebrow">Tài liệu khách gửi</span><h3>Ảnh đính kèm</h3></div>
                  <span>{request.images?.length || 0} ảnh</span>
                </div>
                {request.images?.length > 0 ? (
                  <div className="request-gallery admin-request-reference-gallery">
                    {request.images.map((image) => {
                      const isSelectedAiImage = isSelectedAiCustomRequestImage(image.image_url)
                      const label = isSelectedAiImage ? 'Mẫu AI khách đã chọn' : 'Ảnh tham khảo'
                      return <a href={getImageSrc(image.image_url)} target="_blank" rel="noreferrer" key={image.id} aria-label={`Mở ${label.toLowerCase()} của ${request.title}`}>
                        <img src={getImageSrc(image.image_url)} alt={`${label} khách gửi: ${request.title}`} loading="lazy" />
                        <span>{isSelectedAiImage ? label : 'Mở ảnh'}</span>
                      </a>
                    })}
                  </div>
                ) : (
                  <p className="admin-request-no-images"><span aria-hidden="true">▧</span>Khách chưa gửi ảnh tham khảo hoặc mẫu AI.</p>
                )}
              </div>

              <div className="admin-request-detail-sidebar">
              <aside className="order-detail-card admin-request-action-card">
                <h2>Xử lý yêu cầu</h2>
                <label className="form-label" htmlFor="admin_note">Ghi chú Admin</label>
                <textarea
                  className="form-control mb-3"
                  id="admin_note"
                  rows="5"
                  value={adminNote}
                  onChange={(event) => setAdminNote(event.target.value)}
                  placeholder="Nhập ghi chú cho khách hàng..."
                ></textarea>

                <div className="admin-request-actions">
                  <button className="btn btn-primary-custom" type="button" onClick={() => updateRequest('accepted')}>
                    Tiếp nhận
                  </button>
                  <button className="btn btn-outline-custom" type="button" onClick={() => updateRequest('need_more_info')}>
                    Yêu cầu bổ sung
                  </button>
                  <button className="btn btn-danger-soft" type="button" onClick={() => setRejectOpen(true)}>
                    Từ chối
                  </button>
                  <button className="btn btn-soft" type="button" onClick={saveNote}>
                    Lưu ghi chú
                  </button>
                </div>
              </aside>

              <section className="admin-request-contact-card" aria-label="Thông tin liên hệ khách hàng">
                <div className="admin-request-contact-heading"><span>LIÊN HỆ KHÁCH HÀNG</span><span aria-hidden="true">↗</span></div>
                <strong className="admin-request-contact-name">{request.customer_name || 'Khách hàng'}</strong>
                <div className="admin-request-contact-links">
                  {request.customer_phone ? <a href={`tel:${request.customer_phone}`}><span aria-hidden="true">☎</span><span><small>Số điện thoại</small><strong>{request.customer_phone}</strong></span></a> : <span className="admin-request-contact-missing">Chưa có số điện thoại</span>}
                  {request.customer_email ? <a href={`mailto:${request.customer_email}`}><span aria-hidden="true">✉</span><span><small>Email</small><strong>{request.customer_email}</strong></span></a> : <span className="admin-request-contact-missing">Chưa có email</span>}
                </div>
              </section>

            <HandmadeWorkflow request={request} adminView onChanged={loadRequest} onReady={setCombinedWorkflowActive} />
            {combinedWorkflowActive === false && <div className="admin-request-workflow-grid">
              {request.order ? (
              <>
              <section className="quotation-card custom-order-card admin-request-order-card">
                <span className="section-eyebrow">Đơn hàng Handmade</span>
                <h2>Đã tạo đơn hàng thành công</h2>
                <p>Mã đơn: <strong>{request.order.order_code}</strong></p>
                <p>Tổng giá trị: <strong>{formatCurrency(request.order.total_amount)}</strong></p>
                <p>Tiền cọc đã thanh toán: <strong>{formatCurrency(request.order.deposit_amount || depositFlow.intent?.deposit_amount || Math.round(Number(request.order.subtotal || 0) * 0.5))}</strong></p>
                {depositFlow.intent && <p>Số tiền còn lại: <strong>{formatCurrency(Number(depositFlow.intent.total_snapshot) - Number(depositFlow.intent.deposit_amount))}</strong></p>}
                <Link className="btn btn-primary-custom" to={`/admin/orders/${request.order.id}`}>Xem đơn hàng</Link>
              </section>
              {depositFlow.enabled && depositFlow.intent && <AdminHandmadeDepositPanel key={depositFlow.intent.id || request.id} intent={depositFlow.intent} />}
              </>
            ) : canCreateOrder && depositFlow.checking ? (
              <p role="status">Đang kiểm tra khả năng thanh toán cọc…</p>
            ) : canCreateOrder && depositFlow.enabled ? (
              <AdminHandmadeDepositPanel key={depositFlow.intent?.id || request.id} intent={depositFlow.intent} onConfirmed={(result) => {
                setDepositFlow({ enabled: true, available: true, checking: false, intent: result.intent, error: '' })
                setRequest((current) => ({ ...current, status: 'converted_to_order', status_label: 'Đã chuyển thành đơn hàng', order: result.order }))
                setMessage(`Đã xác nhận tiền cọc và tạo đơn ${result.order?.order_code || ''}.`)
              }} />
            ) : canCreateOrder && depositFlow.available === null ? (
              <p className="alert alert-warning" role="alert">{depositFlow.error || 'Chưa xác định được trạng thái thanh toán cọc. Tải lại trang trước khi tiếp tục.'}</p>
            ) : canCreateOrder && depositFlow.available === false ? (
              <section className="quotation-card custom-order-card admin-request-order-card">
                <span className="section-eyebrow">Tạo đơn hàng</span>
                <h2>Khách hàng đã xác nhận báo giá</h2>
                <p>Tổng giá trị: <strong>{formatCurrency(request.quotation.total_amount)}</strong></p>
                <p>Khách cần đặt cọc 50% tiền hàng: <strong>{formatCurrency(Math.round(Number(request.quotation.unit_price || 0) * Number(request.quotation.quantity || 0) * 0.5))}</strong></p>
                {!orderFormOpen ? (
                  <button className="btn btn-primary-custom" type="button" onClick={() => setOrderFormOpen(true)}>
                    Tạo đơn hàng
                  </button>
                ) : (
                  <form className="quotation-form" onSubmit={createCustomRequestOrder}>
                    <div className="row g-3">
                      <div className="col-md-6">
                        <label className="form-label" htmlFor="receiver_name">Người nhận</label>
                        <input className="form-control" id="receiver_name" name="receiver_name" value={orderForm.receiver_name} onChange={handleOrderFormChange} required />
                      </div>
                      <div className="col-md-6">
                        <label className="form-label" htmlFor="receiver_phone">Số điện thoại</label>
                        <input className="form-control" id="receiver_phone" name="receiver_phone" value={orderForm.receiver_phone} onChange={handleOrderFormChange} required />
                      </div>
                      <div className="col-12">
                        <label className="form-label" htmlFor="shipping_address">Địa chỉ giao hàng</label>
                        <textarea className="form-control" id="shipping_address" name="shipping_address" rows="3" value={orderForm.shipping_address} onChange={handleOrderFormChange} required></textarea>
                      </div>
                      <div className="col-md-6">
                        <label className="form-label" htmlFor="payment_method">Thanh toán</label>
                        <select className="form-select" id="payment_method" name="payment_method" value="bank_transfer" disabled>
                          <option value="bank_transfer">Chuyển khoản cọc 50% tiền hàng</option>
                        </select>
                      </div>
                      <div className="col-md-6">
                        <label className="form-label" htmlFor="order_note">Ghi chú</label>
                        <input className="form-control" id="order_note" name="note" value={orderForm.note} onChange={handleOrderFormChange} />
                      </div>
                    </div>
                    <div className="quotation-form__footer">
                      <button className="btn btn-outline-custom" type="button" onClick={() => setOrderFormOpen(false)} disabled={isCreatingOrder}>Hủy</button>
                      <button className="btn btn-primary-custom" type="submit" disabled={isCreatingOrder}>
                        {isCreatingOrder ? 'Đang tạo...' : 'Tạo đơn hàng'}
                      </button>
                    </div>
                  </form>
                )}
              </section>
            ) : null}
            </div>}
              </div>
            </div>

            {combinedWorkflowActive === false && !request.order && !['rejected', 'cancelled', 'converted_to_order', 'quotation_confirmed'].includes(request.status) && (
              <section className="quotation-card legacy-combined-offer-card admin-request-offer-card" aria-labelledby="legacy-combined-offer-title">
                <div className="admin-request-offer-heading">
                  <div><span className="section-eyebrow">ĐỀ XUẤT CHO KHÁCH HÀNG</span><h2 id="legacy-combined-offer-title">Gửi mẫu thiết kế và báo giá</h2><p>Ảnh thiết kế và chi phí sẽ được gửi cùng một lần.</p></div>
                  <span className="admin-request-offer-step">MẪU + GIÁ</span>
                </div>
                {request.quotation?.adjustment_note && <div className="quotation-note quotation-note--adjustment mb-3">
                  <strong>Phản hồi báo giá gần nhất của khách</strong><p>{request.quotation.adjustment_note}</p>
                </div>}
                <form className="legacy-combined-offer-form" onSubmit={submitLegacyCombinedOffer}>
                  <div className="legacy-combined-offer-fields">
                    <label className="legacy-combined-offer-upload">Ảnh mẫu thiết kế
                      <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handleLegacyOfferImage} />
                      <small>{legacyDesignImage ? `Đã chọn: ${legacyDesignImage.name} · Chọn tệp khác để thay ảnh` : 'JPG, PNG hoặc WEBP · tối đa 5 MB'}</small>
                    </label>
                    {legacyDesignImage && <div className="legacy-combined-offer-preview" aria-label="Ảnh mẫu thiết kế xem trước">
                      <img src={legacyDesignPreviewUrl} alt={`Xem trước mẫu thiết kế: ${legacyDesignImage.name}`} />
                      <span><strong>Ảnh mẫu đã chọn</strong><small>Sẽ được gửi đồng thời với báo giá.</small></span>
                    </div>}
                    <label>Đơn giá (đ)<input type="text" inputMode="decimal" placeholder="400.000" name="unit_price" value={quotationForm.unit_price} onChange={handleQuotationChange} required /></label>
                    <label>Số lượng<input type="number" min="1" max="10000" step="1" name="quantity" value={quotationForm.quantity} onChange={handleQuotationChange} required /></label>
                    <label>Phí vận chuyển (đ)<input type="text" inputMode="decimal" placeholder="30.000" name="shipping_fee" value={quotationForm.shipping_fee} onChange={handleQuotationChange} required /></label>
                    <label>Thời gian hoàn thành dự kiến (ngày)<input type="number" min="1" max="365" step="1" name="completion_days" value={quotationForm.completion_days} onChange={handleQuotationChange} required /></label>
                    <label className="legacy-combined-offer-wide">Ghi chú<textarea rows="3" name="note" value={quotationForm.note} onChange={handleQuotationChange} placeholder="Thông tin thêm về mẫu và báo giá" /></label>
                  </div>
                  <div className="legacy-combined-offer-totals">
                    <div><span>Tổng tiền hàng</span><strong>{formatVndCents(quotationAmounts.subtotal)}</strong></div>
                    <div><span>Tổng thanh toán</span><strong>{formatVndCents(quotationAmounts.total)}</strong></div>
                    <div><span>Cọc dự kiến 50%</span><strong>{formatVndCents(quotationAmounts.deposit)}</strong></div>
                  </div>
                  {legacyOfferReady && !legacyOfferReady.enabled && <p className="legacy-combined-offer-blocked" role="status">
                    {legacyOfferReady?.authRequired
                      ? 'Vui lòng đăng nhập để tiếp tục.'
                      : legacyOfferReady?.accessDenied
                        ? 'Tài khoản hiện tại không có quyền gửi đề xuất.'
                      : legacyOfferReady?.combinedSchemaReady === false
                        ? 'Chức năng gửi đề xuất hiện chưa sẵn sàng.'
                        : legacyOfferReady?.message?.includes('Trạng thái yêu cầu')
                          ? 'Trạng thái yêu cầu hiện tại chưa cho phép gửi đề xuất.'
                          : legacyOfferReady?.message?.includes('Đã có mẫu')
                            ? 'Đang có đề xuất chờ khách phản hồi.'
                            : 'Chưa thể gửi đề xuất lúc này. Vui lòng thử tải lại trang.'}
                  </p>}
                  <button className="btn btn-primary-custom" type="submit" disabled={!legacyOfferReady?.enabled || !legacyOfferValid || isSendingLegacyOffer}>
                    {isSendingLegacyOffer ? 'Đang gửi...' : 'Gửi mẫu thiết kế kèm báo giá'}
                  </button>
                </form>
              </section>
            )}

            <details className="admin-request-history">
              <summary>Lịch sử và trao đổi</summary>
              <div className="admin-request-history-grid">
                {combinedWorkflowActive === false && <>
                  <DesignSamples requestId={request.id} requestStatus={request.status} adminView hideAdminUpload heading="Lịch sử mẫu thiết kế" refreshKey={legacyHistoryRefresh} onChanged={loadRequest} />
                  <LegacyQuotationHistory quotations={request.quotation_history || []} />
                </>}
                <RequestChat requestId={request.id} title="Trao đổi với khách hàng" adminView compactWhenEmpty onMessageSent={loadRequest} />
              </div>
            </details>

            <ConfirmDialog
              open={rejectOpen}
              title="Từ chối yêu cầu này?"
              message="Yêu cầu sẽ kết thúc ở trạng thái đã từ chối. Lịch sử trao đổi, ảnh tham khảo và báo giá vẫn được giữ lại."
              confirmLabel="Từ chối yêu cầu"
              tone="danger"
              isLoading={isRejecting}
              reasonLabel="Lý do từ chối *"
              reasonPlaceholder="Ví dụ: Shop chưa nhận mẫu này vì thời gian hoàn thiện không phù hợp."
              reasonValue={rejectReason}
              reasonRequired
              onReasonChange={setRejectReason}
              onCancel={() => {
                setRejectOpen(false)
                setRejectReason('')
              }}
              onConfirm={rejectRequest}
            />
          </>
        )}
    </section>
  )
}

export default AdminCustomRequestDetail

