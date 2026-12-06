import { useEffect, useRef, useState } from 'react'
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
const formatConfirmationTime = (value) => value ? new Date(value).toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Đang cập nhật'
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

const requestDetailTabs = [
  { id: 'request', label: 'Thông tin yêu cầu' },
  { id: 'design', label: 'Thiết kế và báo giá' },
  { id: 'confirmation', label: 'Xác nhận' },
  { id: 'order', label: 'Đơn hàng và thanh toán' },
]

function getRequestDetailTab(status, hasOrder) {
  if (hasOrder || status === 'converted_to_order' || status === 'quotation_confirmed') return 'order'
  if (['waiting_design_approval', 'waiting_quotation'].includes(status)) return 'design'
  if (['accepted', 'discussing', 'designing', 'revision_requested', 'design_approved', 'quotation_adjustment_requested'].includes(status)) return 'design'
  return 'request'
}

function RequestStepHeading({ title }) {
  return <div className="request-process-heading"><h2>{title}</h2></div>
}

function RequestNextAction({ request, depositFlow }) {
  let title = 'Shop đang tiếp nhận yêu cầu'
  let description = 'Shop sẽ cập nhật tiến độ tại trang này.'

  if (request.status === 'cancelled' || request.status === 'rejected') {
    title = request.status === 'cancelled' ? 'Yêu cầu đã được hủy' : 'Yêu cầu đã kết thúc'
    description = request.cancel_reason || request.reject_reason || 'Quy trình đã dừng; lịch sử yêu cầu vẫn được lưu.'
  } else if (request.order) {
    title = 'Đơn handmade đã được tạo'
    description = 'Theo dõi tiến độ và thanh toán trong chi tiết đơn hàng.'
  } else if (request.status === 'quotation_confirmed') {
    title = depositFlow.checking ? 'Đang kiểm tra bước thanh toán cọc' : 'Báo giá đã được xác nhận'
    description = depositFlow.intent?.status === 'pending'
      ? 'Khoản cọc đang chờ xác nhận từ cửa hàng.'
      : depositFlow.available === false
        ? 'Cửa hàng đang tiếp tục xử lý yêu cầu.'
        : 'Hoàn tất thông tin giao hàng và thanh toán cọc trong tab Đơn hàng và thanh toán.'
  } else if (request.status === 'waiting_quotation' || request.status === 'waiting_design_approval') {
    title = 'Đang chờ bạn xem mẫu và báo giá'
    description = 'Mở tab Thiết kế và báo giá để xem và phản hồi.'
  } else if (request.status === 'quotation_adjustment_requested' || request.status === 'revision_requested') {
    title = 'Shop đang xem đề nghị chỉnh sửa'
    description = 'Cập nhật mới sẽ hiển thị trong phần thiết kế và trao đổi.'
  }

  return <aside className="request-next-action" aria-live="polite">
    <span className="request-next-action-icon" aria-hidden="true">
      <svg viewBox="0 0 20 20" focusable="false"><circle cx="10" cy="10" r="8" /><path d="M10 9v5m0-8h.01" /></svg>
    </span>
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
  const [copiedRequestCode, setCopiedRequestCode] = useState(false)
  const [combinedWorkflowActive, setCombinedWorkflowActive] = useState(null)
  const [depositFlow, setDepositFlow] = useState({ enabled: false, available: null, checking: false, qrConfig: null, intent: null, error: '' })
  const [orderPaymentDetails, setOrderPaymentDetails] = useState({ orderId: null, data: null, status: 'idle' })
  const [activeTab, setActiveTab] = useState('request')
  const hasManuallySelectedTab = useRef(false)
  const requestId = request?.id
  const requestStatus = request?.status
  const requestOrderId = request?.order?.id

  const copyRequestCode = async () => {
    if (!request?.request_code) return
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(String(request.request_code))
      } else {
        const input = document.createElement('textarea')
        input.value = String(request.request_code)
        input.setAttribute('readonly', '')
        input.style.position = 'fixed'
        input.style.opacity = '0'
        document.body.appendChild(input)
        input.select()
        const copied = document.execCommand('copy')
        input.remove()
        if (!copied) throw new Error('clipboard_unavailable')
      }
      setCopiedRequestCode(true)
      window.setTimeout(() => setCopiedRequestCode(false), 1400)
    } catch {
      setCopiedRequestCode(false)
    }
  }

  useEffect(() => {
    hasManuallySelectedTab.current = false
    setActiveTab('request')
  }, [id])

  useEffect(() => {
    if (!requestOrderId) return undefined
    let active = true
    api.get(`/orders/${requestOrderId}`).then((response) => {
      if (active) setOrderPaymentDetails({ orderId: requestOrderId, data: response.data?.data || null, status: 'ready' })
    }).catch(() => {
      if (active) setOrderPaymentDetails({ orderId: requestOrderId, data: null, status: 'error' })
    })
    return () => { active = false }
  }, [requestOrderId])

  useEffect(() => {
    if (requestId && !hasManuallySelectedTab.current) setActiveTab(getRequestDetailTab(requestStatus, Boolean(requestOrderId)))
  }, [requestId, requestStatus, requestOrderId])

  const selectTab = (tabId) => {
    hasManuallySelectedTab.current = true
    setActiveTab(tabId)
  }

  const handleTabKeyDown = (event, index) => {
    let nextIndex = index
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % requestDetailTabs.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + requestDetailTabs.length) % requestDetailTabs.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = requestDetailTabs.length - 1
    else return
    event.preventDefault()
    const nextTab = requestDetailTabs[nextIndex]
    selectTab(nextTab.id)
    document.getElementById(`custom-request-tab-${nextTab.id}`)?.focus()
  }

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

  const orderPaymentData = orderPaymentDetails.orderId === requestOrderId ? orderPaymentDetails.data : null
  const orderPaymentLoadFailed = orderPaymentDetails.orderId === requestOrderId && orderPaymentDetails.status === 'error'
  const orderProgressSteps = ['Xác nhận', 'Thực hiện', 'Giao hàng', 'Hoàn thành']
  const orderProgressByStatus = { confirmed: 0, processing: 1, ready: 1, shipping: 2, delivered: 2, completed: 3 }
  const orderProgressIndex = request?.order ? orderProgressByStatus[request.order.order_status] : undefined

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
            <div className="customer-request-detail-shell">
            <nav className="customer-request-breadcrumb" aria-label="Điều hướng">
              <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span>
              <Link to="/my-custom-requests">Yêu cầu của tôi</Link><span aria-hidden="true">/</span>
              <span aria-current="page">Chi tiết yêu cầu</span>
            </nav>
            <header className="customer-request-hero--refined">
              <div className="customer-request-hero-main">
                <h1>Chi tiết yêu cầu đặt làm</h1>
                <div className="customer-request-meta">
                  <span className="customer-request-code"><strong>{request.request_code || `#${request.id}`}</strong>{request.request_code && <button type="button" onClick={copyRequestCode} aria-label={`Sao chép mã yêu cầu ${request.request_code}`} title="Sao chép mã yêu cầu"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="9" rx="1"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v7A1.5 1.5 0 0 0 3.5 12H5"/></svg>{copiedRequestCode ? 'Đã sao chép' : 'Sao chép mã'}</button>}</span>
                  <time dateTime={request.created_at || undefined}>Gửi ngày {formatDate(request.created_at)}</time>
                </div>
                {request.title && <p className="customer-request-title-subline">{request.title}</p>}
              </div>
              <div className="customer-request-status-panel">
                <span>Trạng thái</span>
                <strong>{request.status_label || 'Đang cập nhật'}</strong>
                {canCancelRequest && <button className="btn btn-danger-soft" type="button" onClick={() => setCancelOpen(true)}>Hủy yêu cầu</button>}
              </div>
            </header>

            <HandmadeFourStepProgress request={request} steps={['Gửi yêu cầu', 'Thiết kế & báo giá', 'Xác nhận / chỉnh sửa', 'Tạo đơn & thực hiện']} />
            <RequestNextAction request={request} depositFlow={depositFlow} />

            <div className="customer-request-tabs" role="tablist" aria-label="Các phần của yêu cầu đặt riêng">
              {requestDetailTabs.map((tab, index) => <button
                className={`customer-request-tab${activeTab === tab.id ? ' is-active' : ''}`}
                id={`custom-request-tab-${tab.id}`}
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls={`custom-request-panel-${tab.id}`}
                tabIndex={activeTab === tab.id ? 0 : -1}
                onClick={() => selectTab(tab.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
              >{tab.label}</button>)}
            </div>

            <div className="customer-request-tab-panel" id="custom-request-panel-request" role="tabpanel" aria-labelledby="custom-request-tab-request" hidden={activeTab !== 'request'}>
            <section className="request-process-section request-process-step-one">
              <div className="request-step-one-columns">
                <div className="request-step-one-main">
                  <h2 className="request-detail-pane-title">Thông tin đặt làm</h2>
                  {request.description && <p className="request-description">{request.description}</p>}
                  <div className="request-info-grid request-step-one-facts">
                    <p><strong>Sản phẩm</strong><span>{request.product_type || 'Chưa cung cấp'}</span></p>
                    <p><strong>Màu sắc</strong><span>{request.color || 'Chưa cung cấp'}</span></p>
                    <p><strong>Kích thước</strong><span>{request.size || 'Chưa cung cấp'}</span></p>
                    <p><strong>Số lượng</strong><span className="request-fact-value--nowrap">{request.quantity !== null && request.quantity !== undefined ? request.quantity : 'Chưa cung cấp'}</span></p>
                    <p><strong>Ngân sách dự kiến</strong><span className="request-fact-value--nowrap">{request.expected_budget !== null && request.expected_budget !== undefined && request.expected_budget !== '' ? formatCurrency(request.expected_budget) : 'Chưa cung cấp'}</span></p>
                    <p><strong>Ngày mong muốn</strong><span className="request-fact-value--nowrap">{request.desired_date ? formatDate(request.desired_date) : 'Chưa cung cấp'}</span></p>
                  </div>
                  {request.admin_note && <p className="request-step-one-shop-note"><strong>Phản hồi từ shop</strong>{request.admin_note}</p>}
                </div>

                <aside className="request-step-one-images">
                  <div className="customer-request-reference-heading">
                    <h3>Ảnh tham khảo <span>{request.images?.length || 0}</span></h3>
                  </div>
                  {request.images?.length > 0 ? <div className="request-gallery customer-request-reference-gallery">
                    {request.images.map((image) => {
                      const isSelectedAiImage = isSelectedAiCustomRequestImage(image.image_url)
                      const label = isSelectedAiImage ? 'Mẫu AI khách đã chọn' : 'Ảnh tham khảo'
                      return <a href={getImageSrc(image.image_url)} target="_blank" rel="noreferrer" key={image.id} aria-label={`Mở ${label.toLowerCase()}: ${request.title}`}>
                        <img src={getImageSrc(image.image_url)} alt={`${label} đã gửi: ${request.title}`} loading="lazy" />
                        <span>{label}</span>
                      </a>
                    })}
                  </div> : <p className="request-empty-images">Chưa có ảnh tham khảo.</p>}
                </aside>
              </div>
            </section>
            </div>

            <div className="customer-request-tab-panel" id="custom-request-panel-design" role="tabpanel" aria-labelledby="custom-request-tab-design" hidden={activeTab !== 'design'}>
            <section className="request-process-section request-process-step-two">
              <div className="customer-request-live-flow">
                <HandmadeWorkflow request={request} customerDetailView onChanged={loadRequest} onReady={setCombinedWorkflowActive} />
                {combinedWorkflowActive === false && <div className={`customer-request-legacy-offer-grid${request.quotation?.design_sample_id ? ' customer-request-legacy-offer-grid--combined' : ''}`}>
                  <DesignSamples
                    requestId={request.id}
                    requestStatus={request.status}
                    combinedQuotation={request.quotation}
                    quotationHistory={request.quotation_history || []}
                    customerDetailView
                    heading="Mẫu thiết kế từ cửa hàng"
                    onChanged={loadRequest}
                  />
                  {!request.quotation?.design_sample_id && request.quotation && <QuotationCard request={request} onChanged={setRequest} />}
                </div>}
              </div>
            </section>
            </div>

            <div className="customer-request-tab-panel" id="custom-request-panel-confirmation" role="tabpanel" aria-labelledby="custom-request-tab-confirmation" hidden={activeTab !== 'confirmation'}>
            <section className="request-process-section request-process-step-three">
              <RequestStepHeading title="Lựa chọn báo giá" />
              {request.status === 'cancelled' || request.status === 'rejected' ? (
                <p className="request-step-state request-step-state--closed" role="status">Yêu cầu đã kết thúc; không còn thao tác xác nhận.</p>
              ) : request.order || request.status === 'quotation_confirmed' ? (
                <p className="request-step-state request-step-state--complete" role="status">Bước xác nhận đã hoàn tất. Thông tin đặt cọc và đơn hàng nằm trong tab Đơn hàng và thanh toán.</p>
              ) : request.quotation?.status === 'sent' && ['waiting_quotation', 'waiting_design_approval'].includes(request.status) ? (
                <div className="request-confirm-hint">
                  <p>Hãy kiểm tra mẫu và báo giá trong tab Thiết kế và báo giá. Lựa chọn xác nhận hoặc chỉnh sửa xuất hiện khi phương án hợp lệ.</p>
                  <button className="request-confirm-tab-link" type="button" onClick={() => selectTab('design')}>Mở thiết kế và báo giá để xác nhận hoặc chỉnh sửa <span aria-hidden="true">→</span></button>
                </div>
              ) : (
                <p className="request-step-state" role="status">Chưa có phương án hợp lệ để xác nhận. Bạn có thể trao đổi với shop ở phần bên dưới.</p>
              )}
            </section>
            </div>

            <div className="customer-request-tab-panel" id="custom-request-panel-order" role="tabpanel" aria-labelledby="custom-request-tab-order" hidden={activeTab !== 'order'}>
            <section className="request-process-section request-process-step-four">
              <RequestStepHeading title="Thanh toán và tiến độ đơn" />
              <div className={`customer-request-order-layout${request.order ? ' has-order' : ''}`}>
                {request.order && <section className="customer-request-order-info" aria-labelledby="customer-request-order-info-title">
                  <h3 id="customer-request-order-info-title">Thông tin đơn hàng</h3>
                  <dl className="customer-request-order-rows">
                    <div><dt>Mã đơn hàng</dt><dd>{request.order.order_code}</dd></div>
                    <div><dt>Trạng thái đơn hàng</dt><dd>{orderStatusText[request.order.order_status] || request.order.order_status || 'Đang cập nhật'}</dd></div>
                  </dl>
                  {Number.isInteger(orderProgressIndex) && <div className="customer-request-order-progress" aria-label={`Tiến độ thực hiện: ${orderProgressSteps[orderProgressIndex]}`}>
                    <div className="customer-request-order-progress__track">{orderProgressSteps.map((step, index) => <span key={step} className={index < orderProgressIndex ? 'is-complete' : index === orderProgressIndex ? 'is-current' : ''}><i aria-hidden="true" />{step}</span>)}</div>
                  </div>}
                  <Link className="btn btn-primary-custom" to={`/orders/${request.order.id}`}>Xem chi tiết đơn hàng <span aria-hidden="true">→</span></Link>
                </section>}

                <section className={`customer-request-payment-column${request.order ? '' : ' customer-request-payment-column--standalone'}`} aria-labelledby={request.order ? 'customer-request-payment-summary-title' : undefined}>
                  {request.order ? <>
                    <h3 id="customer-request-payment-summary-title">Thông tin thanh toán</h3>
                    <dl className="customer-request-payment-rows">
                      <div><dt>Tổng giá trị đơn hàng</dt><dd>{formatCurrency(orderPaymentData?.total_amount ?? request.order.total_amount ?? depositFlow.intent?.total_snapshot)}</dd></div>
                      <div><dt>Tiền đã thanh toán</dt><dd>{orderPaymentData ? formatCurrency(orderPaymentData.paid_amount) : 'Đang cập nhật'}</dd></div>
                      <div className="customer-request-payment-remaining"><dt>Số tiền còn lại</dt><dd>{orderPaymentData ? formatCurrency(orderPaymentData.remaining_amount) : 'Đang cập nhật'}</dd></div>
                      <div><dt>Trạng thái thanh toán</dt><dd>{orderPaymentData?.payment_status_label || (orderPaymentLoadFailed ? 'Chưa tải được trạng thái' : depositFlow.intent?.status === 'pending' ? 'Chờ xác nhận tiền cọc' : 'Đang cập nhật')}</dd></div>
                    </dl>
                    {orderPaymentLoadFailed && <p className="customer-request-payment-load-note" role="status">Chưa tải được chi tiết thanh toán. Bạn vẫn có thể xem đầy đủ tại trang chi tiết đơn hàng.</p>}
                    {depositFlow.enabled && depositFlow.intent?.status === 'pending' && <CustomerHandmadeDepositPanel key={request.id} request={request} qrConfig={depositFlow.qrConfig}
                      initialIntent={depositFlow.intent} simulationMode={depositFlow.simulationMode} compactOrderView onSimulated={(result) => {
                        setDepositFlow((current) => ({ ...current, intent: result.intent, available: true, enabled: true }))
                        setRequest((current) => ({ ...current, status: 'converted_to_order', status_label: 'Đã chuyển thành đơn hàng', order: result.order }))
                      }} />}
                  </> : request.status === 'quotation_confirmed' && depositFlow.enabled ? (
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
              </div>
              {request.order && depositFlow.intent?.status === 'confirmed' && <div className="customer-request-deposit-confirmed" role="status">
                <span aria-hidden="true">✓</span>
                <div><strong>Đặt cọc thành công</strong>
                  <p>{depositFlow.intent.confirmation_source === 'sepay' ? 'SePay đã xác nhận khoản cọc.' : depositFlow.intent.confirmation_source === 'simulation' ? 'Khoản cọc đã được xác nhận trong chế độ trình diễn.' : 'Cửa hàng đã xác nhận khoản cọc sau khi đối soát.'}</p>
                  <small>Thời gian xác nhận: {formatConfirmationTime(depositFlow.intent.confirmed_at)}</small>
                </div>
              </div>}
            </section>
            </div>

            <details className="customer-request-history">
              <summary><svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M4 5h12M4 10h8M4 15h6" /><circle cx="15" cy="14" r="3" /><path d="M15 12.5V14l1 1" /></svg><span>Lịch sử mẫu và trao đổi với cửa hàng</span></summary>
              <div className="customer-request-history-grid">
                <RequestChat requestId={request.id} requestCode={request.request_code || `Yêu cầu #${request.id}`} />
              </div>
            </details>
            </div>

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
