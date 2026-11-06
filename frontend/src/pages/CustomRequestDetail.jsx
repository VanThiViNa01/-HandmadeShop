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
        <div className="quotation-actions">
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
    setDepositFlow({ enabled: false, available: null, checking: false, qrConfig: null, intent: null, error: '' })
    if (!request?.id || request.status !== 'quotation_confirmed' || request.order) return () => { active = false }
    setDepositFlow({ enabled: false, available: null, checking: true, qrConfig: null, intent: null, error: '' })
    api.get(`/custom-requests/${request.id}/deposit-intent-capability`)
      .then(async (capability) => {
        if (!active) return
        if (!capability.data?.data?.enabled) { setDepositFlow({ enabled: false, available: false, checking: false, qrConfig: null, intent: null, error: '' }); return }
        const current = await api.get(`/custom-requests/${request.id}/deposit-intents/current`)
        const state = readCustomerDepositState(current, request.id)
        if (active) setDepositFlow({ enabled: true, available: true, checking: false, ...state, error: '' })
      })
      .catch(() => { if (active) setDepositFlow({ enabled: false, available: null, checking: false, qrConfig: null, intent: null,
        error: 'Không kiểm tra được trạng thái đặt cọc. Hãy tải lại trang trước khi tiếp tục.' }) })
    return () => { active = false }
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

            <div className="customer-request-overview-grid">
              <section className="order-detail-card request-detail-card">
                <div className="customer-request-section-heading"><span className="section-eyebrow">Ý tưởng ban đầu</span><h2>Thông tin bạn đã gửi</h2></div>
                <p className="request-description">{request.description}</p>
                <div className="request-info-grid">
                  <p><strong>Sản phẩm</strong>{request.product_type}</p>
                  <p><strong>Màu sắc</strong>{request.color}</p>
                  <p><strong>Kích thước</strong>{request.size}</p>
                  <p><strong>Số lượng</strong>{request.quantity}</p>
                  <p><strong>Ngân sách dự kiến</strong>{formatCurrency(request.expected_budget)}</p>
                  <p><strong>Ngày mong muốn</strong>{formatDate(request.desired_date)}</p>
                </div>

                <div className="customer-request-reference-heading">
                  <div><span className="section-eyebrow">Hình ảnh</span><h3>Ảnh đã gửi kèm</h3></div>
                  <span>{request.images?.length || 0} ảnh</span>
                </div>
                {request.images?.length > 0 ? (
                  <div className="request-gallery customer-request-reference-gallery">
                    {request.images.map((image) => {
                      const isSelectedAiImage = isSelectedAiCustomRequestImage(image.image_url)
                      const label = isSelectedAiImage ? 'Mẫu AI khách đã chọn' : 'Ảnh tham khảo'
                      return <a href={getImageSrc(image.image_url)} target="_blank" rel="noreferrer" key={image.id} aria-label={`Mở ${label.toLowerCase()}: ${request.title}`}>
                        <img src={getImageSrc(image.image_url)} alt={`${label} đã gửi: ${request.title}`} loading="lazy" />
                        <span>{isSelectedAiImage ? label : 'Mở ảnh tham khảo'}</span>
                      </a>
                    })}
                  </div>
                ) : (
                  <p>Chưa có ảnh gửi kèm.</p>
                )}
              </section>

              <aside className="customer-request-side-stack">
                <section className="order-detail-card request-detail-note-card customer-request-shop-note">
                  <span className="section-eyebrow">Phản hồi từ shop</span>
                  <h2>Ghi chú cửa hàng</h2>
                  <p>{request.admin_note || 'Shop chưa gửi ghi chú cho yêu cầu này.'}</p>
                </section>
                {request.cancel_reason && <section className="order-detail-card customer-request-closed-card"><strong>Yêu cầu đã hủy</strong><p>{request.cancel_reason}</p><small>{formatDate(request.cancelled_at)}</small></section>}
                {request.reject_reason && <section className="order-detail-card customer-request-closed-card customer-request-closed-card--danger"><strong>Thông tin từ cửa hàng</strong><p>{request.reject_reason}</p><small>{formatDate(request.rejected_at)}</small></section>}
              </aside>
            </div>

            <div className="customer-request-live-flow">
              <HandmadeWorkflow request={request} onChanged={loadRequest} onReady={setCombinedWorkflowActive} />
              {combinedWorkflowActive === false && !request.quotation?.design_sample_id && <QuotationCard request={request} onChanged={setRequest} />}
            </div>
            {request.order && (
              <section className="quotation-card custom-order-card customer-request-order-card">
                <div><span className="section-eyebrow">Đơn hàng Handmade</span><h2>Yêu cầu đã thành đơn hàng</h2><p>Mã đơn <strong>{request.order.order_code}</strong></p></div>
                <div className="customer-request-order-total"><span>Tổng cộng</span><strong>{formatCurrency(request.order.total_amount)}</strong></div>
                <Link className="btn btn-primary-custom" to={`/orders/${request.order.id}`}>Xem đơn hàng <span aria-hidden="true">→</span></Link>
              </section>
            )}
            {!request.order && request.status === 'quotation_confirmed' && depositFlow.enabled && (
              <CustomerHandmadeDepositPanel key={request.id} request={request} qrConfig={depositFlow.qrConfig} initialIntent={depositFlow.intent}
                onCreated={({ intent, qrConfig }) => setDepositFlow((current) => ({ ...current, intent, qrConfig }))} />
            )}
            {!request.order && request.status === 'quotation_confirmed' && depositFlow.checking && (
              <p className="customer-request-order-pending" role="status">Đang kiểm tra thông tin thanh toán cọc…</p>
            )}
            {!request.order && request.status === 'quotation_confirmed' && depositFlow.available === false && !depositFlow.checking && (
              <p className="customer-request-order-pending" role="status">
                Đã xác nhận báo giá. Cửa hàng đang chuẩn bị đơn hàng cho bạn.
              </p>
            )}
            {!request.order && request.status === 'quotation_confirmed' && depositFlow.available === null && !depositFlow.checking && depositFlow.error && (
              <p className="alert alert-warning" role="alert">{depositFlow.error}</p>
            )}

            <details className="customer-request-history">
              <summary>Lịch sử mẫu và trao đổi với cửa hàng</summary>
              <div className="customer-request-history-grid">
                {combinedWorkflowActive === false && <DesignSamples
                  requestId={request.id}
                  requestStatus={request.status}
                  combinedQuotation={request.quotation}
                  heading="Lịch sử mẫu thiết kế"
                  onChanged={loadRequest}
                />}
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
