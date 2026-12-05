import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import ConfirmDialog from '../components/ConfirmDialog'
import DesignSamples from '../components/DesignSamples'
import RequestChat from '../components/RequestChat'
import HandmadeWorkflow from '../components/HandmadeWorkflow'
import HandmadeFourStepProgress from '../components/HandmadeFourStepProgress'
import { CustomerHandmadeDepositPanel } from '../components/HandmadeDepositPanels'
import api from '../services/api'
import { isSelectedAiCustomRequestImage } from '../utils/customRequestImage'
import { readCustomerDepositState } from '../utils/handmadeDepositFlow'
import './CustomRequestDetail.css'

const API_ORIGIN = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace('/api', '')

const formatCurrency = (value) => value !== null && value !== undefined && value !== '' ? Number(value).toLocaleString('vi-VN') + 'đ' : 'Chưa có'
const formatDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN') : 'Chưa có'
const getImageSrc = (url) => url?.startsWith('http') ? url : `${API_ORIGIN}${url}`
const orderStatusText = {
  pending: 'Chờ xác nhận đơn',
  confirmed: 'Chờ thực hiện',
  processing: 'Đang làm sản phẩm handmade',
  ready: 'Sản phẩm đã hoàn thiện',
  shipping: 'Đang giao hàng',
  delivered: 'Đã giao hàng',
  completed: 'Hoàn thành đơn hàng',
  cancelled: 'Đơn hàng đã hủy',
}

function RequestStepHeading({ number, title, description }) {
  return <div className="request-process-heading">
    <span>{number}</span>
    <div><p>BƯỚC {number}</p><h2>{title}</h2>{description && <small>{description}</small>}</div>
  </div>
}

function RequestNextAction({ request, depositFlow }) {
  let title = 'Shop đang tiếp nhận yêu cầu'
  let description = 'Thông tin bạn gửi đã được lưu. Shop sẽ cập nhật tiến độ và phản hồi tại trang này.'

  if (request.status === 'cancelled' || request.status === 'rejected') {
    title = request.status === 'cancelled' ? 'Yêu cầu đã được hủy' : 'Yêu cầu đã kết thúc'
    description = request.cancel_reason || request.reject_reason || 'Các bước tiếp theo đã dừng. Lịch sử yêu cầu vẫn được lưu tại đây.'
  } else if (request.order) {
    title = 'Đơn handmade đã được tạo'
    description = 'Bạn có thể theo dõi trạng thái đơn và thông tin thanh toán riêng trong chi tiết đơn hàng.'
  } else if (request.status === 'quotation_confirmed') {
    title = depositFlow.checking ? 'Đang kiểm tra bước thanh toán cọc' : 'Báo giá đã được xác nhận'
    description = depositFlow.intent?.status === 'pending'
      ? 'Khoản cọc đang chờ shop đối soát. Quét QR chưa đồng nghĩa với việc thanh toán đã được xác nhận.'
      : depositFlow.available === false
        ? 'Shop đang tiếp tục chuẩn bị đơn hàng theo quy trình hiện tại.'
        : 'Hoàn tất thông tin nhận hàng và khoản cọc ở Bước 4 để shop tiếp tục xử lý.'
  } else if (request.status === 'waiting_quotation' || request.status === 'waiting_design_approval') {
    title = 'Mẫu thiết kế và báo giá đang chờ bạn xem'
    description = 'Hãy xem phương án ở Bước 2, sau đó xác nhận hoặc gửi yêu cầu chỉnh sửa tại Bước 3.'
  } else if (request.status === 'quotation_adjustment_requested' || request.status === 'revision_requested') {
    title = 'Shop đang xem nội dung chỉnh sửa'
    description = 'Phản hồi mới sẽ xuất hiện trong phần thiết kế, báo giá và trao đổi bên dưới.'
  }

  return <aside className="request-next-action" aria-live="polite">
    <span>TRẠNG THÁI HIỆN TẠI</span>
    <div><strong>{title}</strong><p>{description}</p></div>
    {request.order && <Link className="btn btn-primary-custom" to={`/orders/${request.order.id}`}>Theo dõi đơn hàng <span aria-hidden="true">→</span></Link>}
  </aside>
}

function QuotationHistory({ quotations = [] }) {
  if (quotations.length <= 1) return null

  return (
    <div className="quotation-history">
      <h3>Báo giá trước</h3>
      {quotations.slice(1).map((quotation) => (
        <div className="quotation-history-item" key={quotation.id}>
          <div>
            <strong>{quotation.quotation_code}</strong>
            <span>{quotation.status_label}</span>
          </div>
          <b>{formatCurrency(quotation.total_amount)}</b>
        </div>
      ))}
    </div>
  )
}

function QuotationCard({ request, onChanged }) {
  const quotation = request.quotation
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [adjustmentNote, setAdjustmentNote] = useState('')
  const [rejectReason, setRejectReason] = useState('')
  const [actionError, setActionError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  if (!quotation) return null

  const depositAmount = Math.round(Number(quotation.unit_price || 0) * Number(quotation.quantity || 0) * 0.5)
  const remainingAmount = Math.max(Number(quotation.total_amount || 0) - depositAmount, 0)
  const canRespond = quotation.status === 'sent' && request.status === 'waiting_quotation'

  const confirmQuotation = async () => {
    setActionError('')
    setIsSubmitting(true)

    try {
      const response = await api.patch(`/custom-requests/${request.id}/quotations/${quotation.id}/confirm`)
      onChanged({
        ...request,
        status: response.data.data.request_status,
        status_label: response.data.data.request_status_label,
        quotation: response.data.data.quotation,
        quotation_history: [
          response.data.data.quotation,
          ...(request.quotation_history || []).filter((item) => item.id !== response.data.data.quotation.id),
        ],
      })
      setConfirmOpen(false)
    } catch (requestError) {
      setActionError(requestError.response?.data?.message || 'Không thể xác nhận báo giá.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const requestAdjustment = async () => {
    const note = adjustmentNote.trim()

    if (!note) {
      setActionError('Vui lòng nhập nội dung cần điều chỉnh.')
      return
    }

    setActionError('')
    setIsSubmitting(true)

    try {
      const response = await api.post(`/custom-requests/${request.id}/quotations/${quotation.id}/request-adjustment`, {
        adjustment_note: note,
      })
      onChanged({
        ...request,
        status: response.data.data.request_status,
        status_label: response.data.data.request_status_label,
        quotation: response.data.data.quotation,
        quotation_history: [
          response.data.data.quotation,
          ...(request.quotation_history || []).filter((item) => item.id !== response.data.data.quotation.id),
        ],
      })
      setAdjustOpen(false)
      setAdjustmentNote('')
    } catch (requestError) {
      setActionError(requestError.response?.data?.message || 'Không thể gửi yêu cầu điều chỉnh.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const rejectQuotation = async () => {
    const reason = rejectReason.trim()

    if (!reason) {
      setActionError('Vui lòng nhập lý do từ chối báo giá.')
      return
    }

    setActionError('')
    setIsSubmitting(true)

    try {
      const response = await api.post(`/custom-requests/${request.id}/quotations/${quotation.id}/reject`, {
        reason,
      })
      onChanged(response.data.data)
      setRejectOpen(false)
      setRejectReason('')
    } catch (requestError) {
      setActionError(requestError.response?.data?.message || 'Không thể từ chối báo giá.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <section className="quotation-card customer-quotation-card">
      <div className="quotation-card__header">
        <div>
          <span className="section-eyebrow">Báo giá từ cửa hàng</span>
          <h2>{quotation.quotation_code}</h2>
          <p>{quotation.status_label} · {formatDate(quotation.created_at)}</p>
        </div>
        <span className="quotation-status">{quotation.status_label}</span>
      </div>

      <div className="quotation-breakdown">
        <div>
          <span>Đơn giá</span>
          <strong>{formatCurrency(quotation.unit_price)}</strong>
        </div>
        <div>
          <span>Số lượng</span>
          <strong>{quotation.quantity}</strong>
        </div>
        <div>
          <span>Phí vận chuyển</span>
          <strong>{formatCurrency(quotation.shipping_fee)}</strong>
        </div>
        <div className="quotation-total">
          <span>Tổng báo giá</span>
          <strong>{formatCurrency(quotation.total_amount)}</strong>
        </div>
      </div>

      <div className="quotation-deposit-box">
        <div>
          <span>Đặt cọc trước khi làm</span>
          <strong>{formatCurrency(depositAmount)}</strong>
        </div>
        <p>Khoản cọc bằng 50% tiền hàng. Phần còn lại sau khi cọc: <strong>{formatCurrency(remainingAmount)}</strong>.</p>
      </div>

      {quotation.note && (
        <div className="quotation-note">
          <strong>Ghi chú từ cửa hàng</strong>
          <p>{quotation.note}</p>
        </div>
      )}

      {quotation.adjustment_note && (
        <div className="quotation-note quotation-note--adjustment">
          <strong>Nội dung yêu cầu điều chỉnh</strong>
          <p>{quotation.adjustment_note}</p>
        </div>
      )}

      {actionError && <div className="alert alert-danger mt-3">{actionError}</div>}

      {canRespond && (
        <div className="quotation-actions" id="request-confirm-actions">
          <button className="btn btn-primary-custom" type="button" onClick={() => setConfirmOpen(true)}>
            Xác nhận báo giá
          </button>
          <button className="btn btn-outline-custom" type="button" onClick={() => setAdjustOpen(true)}>
            Yêu cầu điều chỉnh
          </button>
          <button className="btn btn-danger-soft" type="button" onClick={() => setRejectOpen(true)}>
            Từ chối báo giá
          </button>
        </div>
      )}

      <QuotationHistory quotations={request.quotation_history || []} />

      {confirmOpen && (
        <div className="quotation-modal-backdrop">
          <div className="quotation-modal">
            <h2>Bạn xác nhận đồng ý với báo giá này?</h2>
            <p>Mã báo giá: <strong>{quotation.quotation_code}</strong></p>
            <p>Tổng tiền: <strong>{formatCurrency(quotation.total_amount)}</strong></p>
            <p>Cần đặt cọc trước: <strong>{formatCurrency(depositAmount)}</strong></p>
            <div className="quotation-modal-actions">
              <button className="btn btn-outline-custom" type="button" onClick={() => setConfirmOpen(false)} disabled={isSubmitting}>
                Quay lại
              </button>
              <button className="btn btn-primary-custom" type="button" onClick={confirmQuotation} disabled={isSubmitting}>
                {isSubmitting ? 'Đang xác nhận...' : 'Xác nhận'}
              </button>
            </div>
          </div>
        </div>
      )}

      {adjustOpen && (
        <div className="quotation-modal-backdrop">
          <div className="quotation-modal quotation-modal--wide">
            <h2>Yêu cầu điều chỉnh báo giá</h2>
            <label className="form-label" htmlFor="adjustment_note">Lý do / Nội dung cần điều chỉnh *</label>
            <textarea
              className="form-control"
              id="adjustment_note"
              rows="5"
              value={adjustmentNote}
              onChange={(event) => setAdjustmentNote(event.target.value)}
              placeholder="Ví dụ: Tôi muốn trao đổi lại về mức giá."
            ></textarea>
            <div className="quotation-modal-actions">
              <button className="btn btn-outline-custom" type="button" onClick={() => setAdjustOpen(false)} disabled={isSubmitting}>
                Hủy
              </button>
              <button className="btn btn-primary-custom" type="button" onClick={requestAdjustment} disabled={isSubmitting}>
                {isSubmitting ? 'Đang gửi...' : 'Gửi yêu cầu điều chỉnh'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={rejectOpen}
        title="Từ chối báo giá này?"
        message="Yêu cầu Handmade sẽ kết thúc ở trạng thái đã từ chối báo giá. Shop vẫn giữ lịch sử trao đổi và báo giá để xem lại."
        confirmLabel="Từ chối báo giá"
        tone="danger"
        isLoading={isSubmitting}
        reasonLabel="Lý do từ chối *"
        reasonPlaceholder="Ví dụ: Chi phí chưa phù hợp với ngân sách của tôi."
        reasonValue={rejectReason}
        reasonRequired
        onReasonChange={setRejectReason}
        onCancel={() => {
          setRejectOpen(false)
          setRejectReason('')
        }}
        onConfirm={rejectQuotation}
      />
    </section>
  )
}

function CustomRequestDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [request, setRequest] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [isCancelling, setIsCancelling] = useState(false)
  const [combinedWorkflowActive, setCombinedWorkflowActive] = useState(null)
  const [depositFlow, setDepositFlow] = useState({ enabled: false, available: null, checking: false, qrConfig: null, intent: null, error: '' })

  const loadRequest = async () => {
    const response = await api.get(`/custom-requests/${id}`)
    setRequest(response.data.data)
  }

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }

    loadRequest()
      .catch((requestError) => {
        setError(requestError.response?.data?.message || 'Không thể tải chi tiết yêu cầu.')
      })
      .finally(() => setIsLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, navigate])

  useEffect(() => {
    let active = true
    const hasDepositIntent = request?.status === 'quotation_confirmed'
      || (request?.status === 'converted_to_order' && request.order)
    if (!request?.id || !hasDepositIntent) return () => { active = false }
    setDepositFlow((current) => current.intent && String(current.intent.custom_request_id) === String(request.id)
      ? { ...current, checking: true, error: '' }
      : { enabled: false, available: null, checking: true, qrConfig: null, intent: null, simulationMode: false, error: '' })
    let inFlight = false
    const refresh = async () => {
      if (!active || inFlight || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return
      inFlight = true
      try {
        const capability = await api.get(`/custom-requests/${request.id}/deposit-intent-capability`)
        if (!active) return
        if (!capability.data?.data?.enabled) { setDepositFlow({ enabled: false, available: false, checking: false, qrConfig: null, intent: null, error: '' }); return }
        const current = await api.get(`/custom-requests/${request.id}/deposit-intents/current`)
        const state = readCustomerDepositState(current, request.id)
        if (active) setDepositFlow({ enabled: true, available: true, checking: false, ...state, error: '' })
        if (state.intent?.status === 'confirmed' && request.status !== 'converted_to_order') {
          const latest = await api.get(`/custom-requests/${request.id}`)
          if (active) setRequest(latest.data.data)
        }
      } catch {
        if (active) setDepositFlow((current) => ({ ...current, checking: false,
          error: 'Không kiểm tra được trạng thái đặt cọc. Hãy thử tải lại trang nếu trạng thái chưa cập nhật.' }))
      } finally { inFlight = false }
    }
    void refresh()
    const timer = window.setInterval(refresh, 20000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [request?.id, request?.status, request?.order])

  const canCancelRequest = request
    && !request.order
    && !['rejected', 'cancelled', 'converted_to_order', 'quotation_confirmed'].includes(request.status)

  const cancelRequest = async () => {
    const reason = cancelReason.trim()

    if (!reason) {
      setError('Vui lòng nhập lý do hủy yêu cầu.')
      return
    }

    setError('')
    setMessage('')
    setIsCancelling(true)

    try {
      const response = await api.patch(`/custom-requests/${id}/cancel`, { reason })
      setRequest(response.data.data)
      setMessage('Đã hủy yêu cầu Handmade.')
      setCancelOpen(false)
      setCancelReason('')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể hủy yêu cầu Handmade.')
    } finally {
      setIsCancelling(false)
    }
  }

  return (
    <section className="orders-page custom-request-detail-page customer-request-detail-page--refined">
      <div className="container">
        {isLoading && <div className="alert alert-light">Đang tải yêu cầu...</div>}
        {error && <div className="alert alert-danger">{error}</div>}
        {message && <div className="alert alert-success">{message}</div>}

        {request && (
          <>
            <header className="customer-request-hero--refined">
              <div className="customer-request-hero-main">
                <Link className="text-action" to="/my-custom-requests">← Yêu cầu của tôi</Link>
                <span className="section-eyebrow">Chi tiết đặt riêng</span>
                <h1>{request.title}</h1>
                <div className="customer-request-meta"><span>Mã yêu cầu <strong>{request.request_code}</strong></span><span>Gửi ngày {formatDate(request.created_at)}</span></div>
              </div>
              <div className="customer-request-status-panel">
                <span>Trạng thái</span>
                <strong>{request.status_label}</strong>
                {canCancelRequest && <button className="btn btn-danger-soft" type="button" onClick={() => setCancelOpen(true)}>Hủy yêu cầu</button>}
              </div>
            </header>

            <HandmadeFourStepProgress request={request} />
            <RequestNextAction request={request} depositFlow={depositFlow} />

            <section className="request-process-section request-process-step-one">
              <RequestStepHeading number="01" title="Gửi yêu cầu" description="Thông tin và hình ảnh bạn đã chia sẻ với shop." />
              <section className={`order-detail-card request-detail-card request-step-one-card${request.images?.length ? ' request-step-one-card--with-images' : ''}`}>
                <div className="request-step-one-main">
                  {request.description && <p className="request-description">{request.description}</p>}
                  <div className="request-info-grid request-step-one-facts">
                    {request.product_type && <p><strong>Sản phẩm</strong>{request.product_type}</p>}
                    {request.color && <p><strong>Màu sắc</strong>{request.color}</p>}
                    {request.size && <p><strong>Kích thước</strong>{request.size}</p>}
                    {request.quantity !== null && request.quantity !== undefined && <p><strong>Số lượng</strong>{request.quantity}</p>}
                    {request.expected_budget !== null && request.expected_budget !== undefined && request.expected_budget !== '' && <p><strong>Ngân sách dự kiến</strong>{formatCurrency(request.expected_budget)}</p>}
                    {request.desired_date && <p><strong>Ngày mong muốn</strong>{formatDate(request.desired_date)}</p>}
                  </div>
                  {request.admin_note && <p className="request-step-one-shop-note"><strong>Phản hồi từ shop</strong>{request.admin_note}</p>}
                </div>

                {request.images?.length > 0 && <aside className="request-step-one-images">
                  <div className="customer-request-reference-heading">
                    <h3>Ảnh đính kèm <span>{request.images.length}</span></h3>
                  </div>
                  <div className="request-gallery customer-request-reference-gallery">
                    {request.images.map((image) => {
                      const isSelectedAiImage = isSelectedAiCustomRequestImage(image.image_url)
                      const label = isSelectedAiImage ? 'Mẫu AI khách đã chọn' : 'Ảnh tham khảo'
                      return <a href={getImageSrc(image.image_url)} target="_blank" rel="noreferrer" key={image.id} aria-label={`Mở ${label.toLowerCase()}: ${request.title}`}>
                        <img src={getImageSrc(image.image_url)} alt={`${label} đã gửi: ${request.title}`} loading="lazy" />
                        {isSelectedAiImage && <span>{label}</span>}
                      </a>
                    })}
                  </div>
                </aside>}
              </section>
            </section>

            <section className="request-process-section request-process-step-two">
              <RequestStepHeading number="02" title="Thiết kế và báo giá" description="Xem mẫu, giá và thời gian dự kiến trước khi phản hồi." />
              <div className="customer-request-live-flow">
                <HandmadeWorkflow request={request} onChanged={loadRequest} onReady={setCombinedWorkflowActive} />
                {combinedWorkflowActive === false && <div className="customer-request-legacy-offer-grid">
                  <DesignSamples
                    requestId={request.id}
                    requestStatus={request.status}
                    combinedQuotation={request.quotation}
                    heading="Mẫu thiết kế từ cửa hàng"
                    onChanged={loadRequest}
                  />
                  {!request.quotation?.design_sample_id && request.quotation && <QuotationCard request={request} onChanged={setRequest} />}
                </div>}
              </div>
            </section>

            <section className="request-process-section request-process-step-three">
              <RequestStepHeading number="03" title="Khách hàng xác nhận" description="Bạn chỉ cần phản hồi khi đã xem đủ mẫu thiết kế và báo giá." />
              {request.status === 'cancelled' || request.status === 'rejected' ? (
                <p className="request-step-state request-step-state--closed" role="status">Yêu cầu đã kết thúc; không còn thao tác xác nhận.</p>
              ) : request.order || request.status === 'quotation_confirmed' ? (
                <p className="request-step-state request-step-state--complete" role="status">Bước xác nhận đã hoàn tất. Thông tin đặt cọc hoặc đơn hàng nằm ở Bước 4.</p>
              ) : request.quotation?.status === 'sent' && ['waiting_quotation', 'waiting_design_approval'].includes(request.status) ? (
                <div className="request-confirm-hint">
                  <p>Hãy kiểm tra mẫu và báo giá tại Bước 2. Nút xác nhận hoặc yêu cầu chỉnh sửa chỉ xuất hiện khi phương án hợp lệ.</p>
                  <a href="#request-confirm-actions">Đến lựa chọn xác nhận / chỉnh sửa <span aria-hidden="true">↓</span></a>
                </div>
              ) : (
                <p className="request-step-state" role="status">Chưa có phương án hợp lệ để xác nhận. Bạn có thể trao đổi với shop ở phần bên dưới.</p>
              )}
            </section>

            <section className="request-process-section request-process-step-four">
              <RequestStepHeading number="04" title="Đơn hàng, thanh toán và giao hàng" description="Thanh toán và trạng thái xử lý đơn là hai thông tin riêng biệt." />
              {request.order ? (
                <>
                <section className="quotation-card custom-order-card customer-request-order-card">
                  <div><span className="section-eyebrow">Đơn hàng handmade</span><h3>Đơn hàng đã được tạo</h3><p>Mã đơn <strong>{request.order.order_code}</strong></p></div>
                  <div className="customer-request-order-total"><span>Trạng thái đơn hàng</span><strong>{orderStatusText[request.order.order_status] || request.order.order_status || 'Đang cập nhật'}</strong></div>
                  <div className="customer-request-payment-hint"><span>Tiền cọc đã thanh toán</span><p>{formatCurrency(request.order.deposit_amount || depositFlow.intent?.deposit_amount)}</p></div>
                  {depositFlow.intent && <div className="customer-request-payment-hint"><span>Số tiền còn lại</span><p>{formatCurrency(request.order.remaining_amount || (Number(depositFlow.intent.total_snapshot) - Number(depositFlow.intent.deposit_amount)))}</p></div>}
                  <Link className="btn btn-primary-custom" to={`/orders/${request.order.id}`}>Xem chi tiết đơn <span aria-hidden="true">→</span></Link>
                </section>
                {depositFlow.enabled && depositFlow.intent && <CustomerHandmadeDepositPanel key={request.id} request={request} qrConfig={depositFlow.qrConfig}
                  initialIntent={depositFlow.intent} simulationMode={depositFlow.simulationMode} onSimulated={(result) => {
                    setDepositFlow((current) => ({ ...current, intent: result.intent, available: true, enabled: true }))
                    setRequest((current) => ({ ...current, status: 'converted_to_order', status_label: 'Đã chuyển thành đơn hàng', order: result.order }))
                  }} />}
                </>
              ) : request.status === 'quotation_confirmed' && depositFlow.enabled ? (
                <CustomerHandmadeDepositPanel key={request.id} request={request} qrConfig={depositFlow.qrConfig} initialIntent={depositFlow.intent}
                  simulationMode={depositFlow.simulationMode}
                  onCreated={({ intent, qrConfig, simulationMode }) => setDepositFlow((current) => ({ ...current, intent, qrConfig, simulationMode }))}
                  onSimulated={(result) => {
                    setDepositFlow((current) => ({ ...current, intent: result.intent, available: true, enabled: true }))
                    setRequest((current) => ({ ...current, status: 'converted_to_order', status_label: 'Đã chuyển thành đơn hàng', order: result.order }))
                  }} />
              ) : request.status === 'quotation_confirmed' && depositFlow.checking ? (
                <p className="customer-request-order-pending" role="status">Đang kiểm tra thông tin thanh toán cọc…</p>
              ) : request.status === 'quotation_confirmed' && depositFlow.available === false ? (
                <p className="customer-request-order-pending" role="status">Đã xác nhận báo giá. Cửa hàng đang chuẩn bị bước tiếp theo cho bạn.</p>
              ) : request.status === 'quotation_confirmed' && depositFlow.available === null && depositFlow.error ? (
                <p className="alert alert-warning" role="alert">{depositFlow.error}</p>
              ) : (
                <p className="request-step-state">Thông tin đơn hàng và thanh toán sẽ xuất hiện tại đây sau khi hoàn tất các bước trước.</p>
              )}
            </section>

            <details className="customer-request-history">
              <summary>Lịch sử mẫu và trao đổi với cửa hàng</summary>
              <div className="customer-request-history-grid">
                <RequestChat requestId={request.id} title="Trao đổi với cửa hàng" />
              </div>
            </details>

            <ConfirmDialog
              open={cancelOpen}
              title="Hủy yêu cầu Handmade?"
              message="Yêu cầu sẽ dừng xử lý, nhưng ảnh, tin nhắn và lịch sử báo giá vẫn được giữ lại."
              confirmLabel="Hủy yêu cầu"
              tone="danger"
              isLoading={isCancelling}
              reasonLabel="Lý do hủy *"
              reasonPlaceholder="Ví dụ: Tôi muốn thay đổi ý tưởng và sẽ gửi yêu cầu mới sau."
              reasonValue={cancelReason}
              reasonRequired
              onReasonChange={setCancelReason}
              onCancel={() => {
                setCancelOpen(false)
                setCancelReason('')
              }}
              onConfirm={cancelRequest}
            />

          </>
        )}
      </div>
    </section>
  )
}

export default CustomRequestDetail
