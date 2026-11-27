import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import BankTransferQr from '../components/BankTransferQr'
import ConfirmDialog from '../components/ConfirmDialog'
import OrderContactDialog from '../components/OrderContactDialog'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { canReviewOrder, getHandmadeOrderProgress, getOrdinaryOrderProgress, getOrderActions } from '../utils/orderActions'
import { getCategoryAwareRecommendations } from '../utils/recommendProducts'
import { notifyOrderCompleted } from '../utils/recommendationEvents'
import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'
import './OrderDetail.css'
import {
  PAYMENT_METHOD_LABELS,
} from '../constants/payment'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const renderStars = (rating) => '★'.repeat(Number(rating || 0)) + '☆'.repeat(5 - Number(rating || 0))
const formatDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN') : ''
const formatTime = (value) => value ? new Date(value).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''
const getCustomerOrderNote = (note = '') => {
  const value = String(note || '').trim()
  if (!/^Đơn hàng từ yêu cầu Handmade\b/i.test(value)) return value
  return value.match(/(?:^|\n)Ghi chú nhận hàng:\s*([\s\S]*)$/i)?.[1]?.trim() || ''
}
const getOrderStatusClass = (status = '') => {
  if (['completed', 'delivered'].includes(status)) return 'is-success'
  if (['cancelled', 'canceled'].includes(status)) return 'is-danger'
  if (['shipping', 'delivering', 'processing', 'ready'].includes(status)) return 'is-progress'
  return 'is-pending'
}
const getTimelineMessage = (order) => {
  if (['cancelled', 'canceled'].includes(order.order_status)) return 'Đơn hàng đã được hủy. Bạn vẫn có thể đặt lại món handmade mình thích.'
  if (order.order_status === 'completed') return 'Đơn hàng đã hoàn tất. Cảm ơn bạn đã ủng hộ Len Nhà Mình!'
  if (order.order_status === 'delivered') return 'Đơn hàng đã được giao. Cảm ơn bạn đã tin tưởng Len Nhà Mình!'
  if (['shipping', 'delivering'].includes(order.order_status)) return 'Đơn hàng đang trên đường giao đến bạn.'
  if (['processing', 'ready', 'preparing'].includes(order.order_status)) return 'Đơn hàng đang được shop chuẩn bị cẩn thận.'
  if (order.order_status === 'confirmed') return 'Đơn đã được xác nhận và đang chờ bàn giao cho đơn vị vận chuyển.'
  if (!order.custom_request_id && order.order_status === 'pending' && order.payment_method === 'bank_transfer'
    && ['pending', 'unpaid'].includes(order.payment_status)) {
    return 'Vui lòng chuyển khoản theo thông tin thanh toán. Đơn hàng sẽ được xử lý sau khi cửa hàng xác nhận đã nhận đủ tiền.'
  }
  return 'Shop đã nhận đơn và đang chờ xác nhận.'
}

function OrderProgressIcon({ stepKey }) {
  const iconByStep = {
    pending: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4.5V3h6v1.5M8 12l2.5 2.5L16 9" /></>,
    confirmed: <><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M8 5V3.5h8V5M8 12l2.5 2.5L16 9" /></>,
    processing: <><path d="M12 3.5c-2.4 0-4.4 1.7-4.4 3.9 0 1.4.8 2.4 1.7 3.3-1.5.8-2.7 1.8-2.7 3.7a5.4 5.4 0 0 0 10.8 0c0-1.9-1.2-2.9-2.7-3.7.9-.9 1.7-1.9 1.7-3.3 0-2.2-2-3.9-4.4-3.9Z" /><path d="M9 7.5c1.5 1 4.5 1 6 0M8.5 15c2.2-1 4.8-1 7 0" /></>,
    ready: <><path d="m5 12 4.2 4.2L19 6.5" /><path d="M12 3.5 14 5l2.5-.2.6 2.4 2 1.5-.8 2.4.8 2.4-2 1.5-.6 2.4L14 17l-2 1.5L10 17l-2.5.2-.6-2.4-2-1.5.8-2.4-.8-2.4 2-1.5.6-2.4L10 5l2-1.5Z" /></>,
    shipping: <><path d="M3 7h11v10H3zM14 10h4l3 3v4h-7z" /><circle cx="7.5" cy="18" r="1.8" /><circle cx="18" cy="18" r="1.8" /></>,
    delivered: <><path d="m5 12 4.2 4.2L19 6.5" /><circle cx="12" cy="12" r="9" /></>,
    completed: <><path d="m5 12 4.2 4.2L19 6.5" /><circle cx="12" cy="12" r="9" /></>,
  }

  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {iconByStep[stepKey] || <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l2.5 1.5" /></>}
    </svg>
  )
}

function BankTransferGuide({ order, onReportTransfer, isReportingTransfer }) {
  if (order.payment_method !== 'bank_transfer' || ['cancelled', 'canceled'].includes(order.order_status)) return null
  const legacy = order.ordinary_transfer
  if (legacy ? !legacy.can_pay : (!order.next_payment_stage || order.payment_blocked_reason)) return null
  const paymentAmount = legacy ? legacy.amount : order.next_payment_amount
  const report = order.transfer_report
  const isAwaitingShop = report?.report?.status === 'reported'

  return (
    <section className="order-detail-transfer-process" aria-labelledby="order-transfer-title">
      <header className="order-detail-transfer-process__header">
        <div>
          <span className="section-eyebrow">THANH TOÁN</span>
          <h2 id="order-transfer-title">Chuyển khoản đơn hàng</h2>
          <p>{isAwaitingShop
            ? 'Thông báo chuyển khoản của bạn đã được gửi. Cửa hàng đang kiểm tra và sẽ cập nhật trạng thái đơn tại đây.'
            : 'Quét mã QR bên dưới. Shop sẽ xác nhận sau khi đối soát.'}</p>
        </div>
        <strong className="order-detail-transfer-process__amount">{formatCurrency(paymentAmount)}</strong>
      </header>
      {isAwaitingShop ? (
        <div className="order-transfer-report-status" role="status">
          <strong>Đang chờ cửa hàng xác nhận</strong>
          <span>Đã gửi thông báo chuyển khoản. Vui lòng chờ cửa hàng xác nhận.</span>
          <small>Thời gian gửi: {formatDate(report.report.reported_at)} · {formatTime(report.report.reported_at)}</small>
        </div>
      ) : (
        <>
          {report?.report?.status === 'not_received' && <p className="alert alert-warning order-transfer-report-warning" role="status">Cửa hàng chưa xác nhận nhận được tiền. Bạn có thể kiểm tra lại giao dịch rồi gửi thông báo lần nữa.</p>}
          <div className="payment-guide order-detail-bank-guide">
            <BankTransferQr amount={paymentAmount} content={order.order_code} config={order.bank_transfer_config} />
          </div>
          {report?.available ? (
            <button className="btn btn-primary-custom order-transfer-report-button" type="button"
              onClick={onReportTransfer} disabled={!report.can_report || isReportingTransfer}>
              {isReportingTransfer ? 'Đang gửi thông báo…' : 'Tôi đã chuyển khoản'}
            </button>
          ) : (
            <p className="order-transfer-report-unavailable" role="status">Tính năng thông báo chuyển khoản đang chờ cửa hàng kích hoạt.</p>
          )}
        </>
      )}
    </section>
  )
}

function OrderDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [order, setOrder] = useState(null)
  const [recommendedProducts, setRecommendedProducts] = useState([])
  const [paymentMethod, setPaymentMethod] = useState('cod')
  const [isLoading, setIsLoading] = useState(true)
  const [isSavingPayment, setIsSavingPayment] = useState(false)
  const [isReportingTransfer, setIsReportingTransfer] = useState(false)
  const [reviewTarget, setReviewTarget] = useState(null)
  const [reviewForm, setReviewForm] = useState({ rating: 5, comment: '' })
  const [isSubmittingReview, setIsSubmittingReview] = useState(false)
  const [addingProductId, setAddingProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false)
  const [contactDialogOpen, setContactDialogOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [isCancellingOrder, setIsCancellingOrder] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const lastOrderStatusRef = useRef(null)

  const loadOrder = useCallback(async () => {
    const response = await api.get(`/orders/${id}`)
    const nextOrder = response.data.data
    const previousStatus = lastOrderStatusRef.current
    const nextIsRecommendationPurchase = ['completed', 'delivered'].includes(nextOrder?.order_status)
    if (previousStatus && !['completed', 'delivered'].includes(previousStatus) && nextIsRecommendationPurchase) notifyOrderCompleted()
    lastOrderStatusRef.current = nextOrder?.order_status || null
    setOrder(nextOrder)
    return nextOrder
  }, [id])

  const reportTransfer = async () => {
    if (isReportingTransfer) return
    setError('')
    setMessage('')
    setIsReportingTransfer(true)
    try {
      const isHandmadeBalance = Boolean(order?.custom_request_id) && order?.next_payment_stage === 'balance'
      const endpoint = isHandmadeBalance
        ? `/orders/${id}/handmade-balance/transfer-report`
        : `/orders/${id}/transfer-report`
      const response = await api.post(endpoint)
      await loadOrder()
      setMessage(response.data.message || 'Đã gửi thông báo chuyển khoản cho cửa hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể gửi thông báo chuyển khoản. Vui lòng thử lại.')
    } finally {
      setIsReportingTransfer(false)
    }
  }

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }

    const loadPage = async () => {
      try {
        const [orderResponse, productResponse] = await Promise.all([
          api.get(`/orders/${id}`),
          api.get('/products'),
        ])
        const orderData = orderResponse.data.data
        const products = productResponse.data.data || []
        const orderedProductIds = (orderData.items || []).map((item) => Number(item.product_id)).filter(Boolean)

        lastOrderStatusRef.current = orderData?.order_status || null
        setOrder(orderData)
        setRecommendedProducts(
          getCategoryAwareRecommendations({
            products,
            referenceItems: orderData.items || [],
            excludeProductIds: orderedProductIds,
            limit: 5,
          }),
        )
      } catch (requestError) {
        setError(requestError.response?.data?.message || 'Không thể tải đơn hàng.')
      } finally {
        setIsLoading(false)
      }
    }

    loadPage()
  }, [id, navigate])

  useEffect(() => {
    if (['completed', 'cancelled', 'canceled'].includes(order?.order_status)) return undefined
    let active = true
    let inFlight = false
    const refreshOrder = async () => {
      if (!active || inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      try { await loadOrder() } catch { /* Retain current order data during temporary network errors. */ }
      finally { inFlight = false }
    }
    const timer = window.setInterval(refreshOrder, 20000)
    document.addEventListener('visibilitychange', refreshOrder)
    window.addEventListener('focus', refreshOrder)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshOrder)
      window.removeEventListener('focus', refreshOrder)
    }
  }, [loadOrder, order?.order_status])

  const cancelOrder = async () => {
    try {
      setError('')
      setMessage('')
      setIsCancellingOrder(true)

      const actions = getOrderActions(order)
      if (!actions.canDirectCancel && !actions.canRequestCancel) { setError(actions.cancellationReason); return }
      if (actions.canRequestCancel) {
        await api.post(`/orders/${id}/cancel-request`, { reason: cancelReason })
        setMessage('Đã gửi yêu cầu hủy đơn. Admin sẽ kiểm tra và phản hồi.')
      } else {
        await api.patch(`/orders/${id}/cancel`)
        setMessage('Hủy đơn hàng thành công.')
      }

      setCancelConfirmOpen(false)
      setCancelReason('')
      await loadOrder()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể hủy đơn hàng.')
    } finally {
      setIsCancellingOrder(false)
    }
  }

  const savePaymentMethod = async () => {
    try {
      setError('')
      setMessage('')
      setIsSavingPayment(true)
      const actions = getOrderActions(order)
      if (!actions.canSelectPayment) { setError(actions.paymentReason || 'Không thể đổi phương thức thanh toán.'); return }
      const selectedMethod = actions.paymentMethods.includes(paymentMethod) ? paymentMethod : actions.paymentMethods[0]
      const response = await api.patch(`/orders/${id}/payment-method`, { payment_method: selectedMethod })
      setOrder(response.data.data)
      setMessage('Đã chọn phương thức thanh toán.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể chọn phương thức thanh toán.')
    } finally {
      setIsSavingPayment(false)
    }
  }

  const handleAddToCart = async (product) => {
    setMessage('')
    setError('')

    if (Number(product.stock_quantity || 0) < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }

    try {
      setAddingProductId(product.id)
      await api.post('/cart/items', { product_id: product.id, quantity: 1 })
      window.dispatchEvent(new Event('cartChanged'))
      setMessage('Đã thêm sản phẩm vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
    } finally {
      setAddingProductId(null)
    }
  }

  const handleToggleFavorite = async (event, product) => {
    event.preventDefault()
    event.stopPropagation()
    setMessage('')
    setError('')

    try {
      setFavoritingProductId(product.id)
      await toggleProductFavorite({
        product,
        api,
        navigate,
        onSuccess: (favorite) => setRecommendedProducts((current) => applyFavoriteChange(current, favorite)),
        onMessage: setMessage,
        onError: setError,
      })
    } finally {
      setFavoritingProductId(null)
    }
  }

  const openReviewForm = (item) => {
    setError('')
    setMessage('')
    setReviewTarget(item)
    setReviewForm({ rating: 5, comment: '' })
  }

  const submitReview = async (event) => {
    event.preventDefault()
    if (!reviewTarget) return

    try {
      setError('')
      setMessage('')
      setIsSubmittingReview(true)
      await api.post('/reviews', {
        order_id: order.id,
        product_id: reviewTarget.product_id,
        rating: Number(reviewForm.rating),
        comment: reviewForm.comment,
      })
      setMessage('Gửi đánh giá thành công.')
      setReviewTarget(null)
      await loadOrder()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể gửi đánh giá.')
    } finally {
      setIsSubmittingReview(false)
    }
  }

  const { canDirectCancel, canRequestCancel, canSelectPayment, cancellationReason, paymentReason, paymentMethods } = getOrderActions(order)
  const handmadeProgress = getHandmadeOrderProgress(order)
  const ordinaryProgress = getOrdinaryOrderProgress(order)
  const selectedPaymentMethod = paymentMethods.includes(paymentMethod) ? paymentMethod : paymentMethods[0]
  const customerOrderNote = getCustomerOrderNote(order?.note)
  const simulatedTransferConfirmed = order?.transfer_report?.report?.status === 'confirmed'
    && order.transfer_report.report.review_note?.startsWith('MANUAL_TRANSFER_SIMULATION:')
  const simulatedHandmadeBalance = order?.custom_request_id
    ? order.payments?.find((payment) => payment.payment_stage === 'balance'
      && payment.status === 'paid' && payment.is_simulated_confirmation)
    : null
  const showSimulationSuccess = Boolean(simulatedTransferConfirmed || simulatedHandmadeBalance)

  return (
    <section className="orders-page order-detail-polished-page order-detail-readable-page order-detail-customer-modern">
      <div className="container order-detail-polished-container">
        {isLoading && <div className="alert alert-light">Đang tải đơn hàng...</div>}
        {error && <div className="alert alert-danger">{error}</div>}
        {message && !showSimulationSuccess && <div className="alert alert-success">{message}</div>}
        {showSimulationSuccess && <div className="order-transfer-simulation-notice" role="status">
          <span className="order-transfer-simulation-notice__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false"><path d="M20 6 9 17l-5-5" /></svg>
          </span>
          <div className="order-transfer-simulation-notice__content">
            <div className="order-transfer-simulation-notice__heading">
              <strong>Thanh toán thành công</strong>
            </div>
            <p>Cảm ơn bạn! Đơn hàng đang được chuẩn bị để giao đến bạn.</p>
            {simulatedHandmadeBalance ? (
              <small className="order-transfer-simulation-notice__payment-summary">
                <span>Đã cọc</span><strong>{formatCurrency(order.deposit_amount)}</strong>
                <span>Thanh toán còn lại</span><strong>{formatCurrency(simulatedHandmadeBalance.amount)}</strong>
                <span>Tổng đã thanh toán</span><strong>{formatCurrency(order.paid_amount)}</strong>
                <span>Xác nhận lúc</span><strong>{formatDate(simulatedHandmadeBalance.paid_at)} · {formatTime(simulatedHandmadeBalance.paid_at)}</strong>
              </small>
            ) : (
              <small><span>Số tiền</span><strong>{formatCurrency(order.transfer_report.report.amount_snapshot)}</strong><span className="order-transfer-simulation-notice__separator">·</span><span>Xác nhận lúc</span><strong>{formatDate(order.transfer_report.report.reviewed_at)} · {formatTime(order.transfer_report.report.reviewed_at)}</strong></small>
            )}
          </div>
        </div>}

        {order && (
          <>
            <nav className="orders-breadcrumb order-detail-breadcrumb" aria-label="breadcrumb">
              <Link to="/">Trang chủ</Link>
              <span>/</span>
              <Link to="/orders">Đơn hàng của tôi</Link>
              <span>/</span>
              <strong>{order.order_code}</strong>
            </nav>

            <div className="order-detail-hero">
              <div>
                <span className="section-eyebrow">CHI TIẾT ĐƠN HÀNG</span>
                <h1>Chi tiết đơn hàng {order.order_code}</h1>
                <p className="order-detail-code-line">Ngày đặt {formatDate(order.created_at)} · {formatTime(order.created_at)}</p>
              </div>
              <aside className={`order-detail-status-pill ${getOrderStatusClass(order.order_status)}`}>
                <span>Trạng thái đơn hàng</span>
                <strong>{order.order_status_label}</strong>
              </aside>
            </div>

            {order.custom_request_id && (
              <div className="custom-order-source order-detail-handmade-source">
                <span>Đơn hàng từ yêu cầu Handmade {order.custom_request_code}</span>
                <Link className="text-action" to={`/custom-requests/${order.custom_request_id}`}>Xem yêu cầu Handmade</Link>
              </div>
            )}

                <section className={`order-tracking-card order-detail-customer-tracking ${['cancelled', 'canceled'].includes(order.order_status) ? 'is-cancelled' : ''}`}>
              <div className="order-detail-card-head">
                <div>
                  <span className="section-eyebrow">THEO DÕI ĐƠN</span>
                  <h2>{['cancelled', 'canceled'].includes(order.order_status) ? 'Đơn hàng đã hủy' : 'Hành trình đơn hàng'}</h2>
                </div>
              </div>
              {handmadeProgress?.cancelled ? (
                <div className="order-detail-cancelled-banner" role="status">
                  <span aria-hidden="true">×</span>
                  <div><strong>Đơn hàng handmade đã hủy</strong><small>Tiến độ sản xuất đã dừng.</small></div>
                </div>
              ) : ['cancelled', 'canceled'].includes(order.order_status) ? (
                <div className="order-detail-cancelled-banner" role="status">
                  <span aria-hidden="true">×</span>
                  <div><strong>Đơn hàng này đã được hủy</strong><small>{getTimelineMessage(order)}</small></div>
                </div>
              ) : handmadeProgress ? (
                <>
                  <div className="order-tracking-steps order-detail-handmade-steps">
                    {handmadeProgress.steps.map((step, index) => (
                      <div className={`order-tracking-step ${step.isDone ? 'is-done' : ''} ${step.isCurrent ? 'is-current' : ''}`} key={step.key}>
                        <b><OrderProgressIcon stepKey={step.key} /></b>
                        <span>{step.label}</span>
                        {index === 0 && <small>{formatDate(order.created_at)} · {formatTime(order.created_at)}</small>}
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="order-tracking-steps">
                    {ordinaryProgress?.steps.map((step, index) => (
                      <div className={`order-tracking-step ${step.isDone ? 'is-done' : ''} ${step.isCurrent ? 'is-current' : ''}`} key={step.key}>
                        <b><OrderProgressIcon stepKey={step.key} /></b>
                        <span>{step.label}</span>
                        {index === 0 && <small>{formatDate(order.created_at)} · {formatTime(order.created_at)}</small>}
                      </div>
                    ))}
                  </div>
                </>
              )}
                </section>

            <BankTransferGuide order={order} onReportTransfer={reportTransfer} isReportingTransfer={isReportingTransfer} />

            <div className="order-detail-polished-grid order-detail-ticket-grid order-detail-main-grid">
              <div className="order-detail-main-column order-detail-main-column--details">
              <div className="order-detail-card order-detail-products-card">
                <div className="order-detail-card-head">
                  <span className="order-detail-heading-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M5 8h14l1 13H4L5 8Z" /><path d="M9 9V6a3 3 0 0 1 6 0v3" /></svg></span>
                  <div>
                    <span className="section-eyebrow">Sản phẩm</span>
                    <h2>Sản phẩm trong đơn</h2>
                  </div>
                  <strong>{order.items?.length || 0} món</strong>
                </div>

                <div className="order-detail-product-list">
                  {order.items.map((item) => (
                    <div className="order-item-row order-item-review-row order-detail-product-row" key={item.id}>
                      <Link className="order-item-image" to={item.product_id ? `/products/${item.product_id}` : `/orders/${order.id}`}>
                        {item.image_url ? <img src={getImageSrc(item.image_url)} alt={item.product_name} /> : <span>LH</span>}
                      </Link>
                      <div className="order-detail-product-info">
                        <strong>{item.product_name}</strong>
                        <span>{item.quantity} × {formatCurrency(item.price)} <small>đơn giá</small></span>
                        {item.review ? (
                          <div className="order-review-done">
                            <b>{renderStars(item.review.rating)}</b>
                            {item.review.comment && <p>{item.review.comment}</p>}
                            <em>Đã đánh giá</em>
                          </div>
                        ) : canReviewOrder(order) && item.product_id ? (
                          <button className="review-open-button" type="button" onClick={() => openReviewForm(item)}>
                            Đánh giá sản phẩm
                          </button>
                        ) : null}
                      </div>
                      <strong className="order-detail-item-subtotal"><small>Thành tiền</small>{formatCurrency(item.subtotal)}</strong>
                    </div>
                  ))}
                </div>
                {customerOrderNote && (
                  <div className="order-detail-order-note">
                    <strong>Ghi chú đơn hàng</strong>
                    <p>{customerOrderNote}</p>
                  </div>
                )}
              </div>

              <section className="order-detail-card order-detail-summary-card">
                <div className="order-detail-card-head">
                  <span className="order-detail-heading-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z" /><circle cx="12" cy="9" r="2.3" /></svg></span>
                  <div>
                    <span className="section-eyebrow">GIAO HÀNG</span>
                    <h2>Thông tin giao hàng</h2>
                  </div>
                </div>
                <div className="order-detail-info-list">
                  <p><strong>Người nhận</strong><span>{order.receiver_name}</span></p>
                  <p><strong>Số điện thoại</strong><span>{order.receiver_phone}</span></p>
                  <p><strong>Địa chỉ</strong><span>{order.shipping_address}</span></p>
                </div>
              </section>

              <section className="order-detail-card order-detail-shipping-update-card">
                <div className="order-detail-card-head">
                  <span className="order-detail-heading-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7h11v10H3zM14 10h4l3 3v4h-7z" /><circle cx="7.5" cy="18" r="1.7" /><circle cx="18" cy="18" r="1.7" /></svg></span>
                  <div>
                    <span className="section-eyebrow">VẬN CHUYỂN</span>
                    <h2>Cập nhật vận chuyển</h2>
                  </div>
                </div>
                {['shipping', 'delivering', 'delivered', 'completed'].includes(order.order_status) ? (
                  <div className="order-detail-shipping-current" role="status">
                    <span className="order-detail-shipping-current__marker" aria-hidden="true"><OrderProgressIcon stepKey={order.order_status === 'delivering' ? 'shipping' : order.order_status} /></span>
                    <div>
                      <strong>{order.order_status_label}</strong>
                      <p>{getTimelineMessage(order)}</p>
                    </div>
                  </div>
                ) : ['cancelled', 'canceled'].includes(order.order_status) ? (
                  <p className="order-detail-shipping-empty">Đơn đã hủy nên không có cập nhật vận chuyển.</p>
                ) : (
                  <p className="order-detail-shipping-empty">Cập nhật vận chuyển sẽ xuất hiện sau khi đơn được bàn giao.</p>
                )}
              </section>
              </div>

              <div className="order-detail-main-column order-detail-main-column--payment">
              <section className="order-detail-card order-detail-total-card">
                <div className="order-detail-card-head">
                  <span className="order-detail-heading-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18M7 15h3" /></svg></span>
                  <div>
                    <span className="section-eyebrow">TỔNG KẾT</span>
                    <h2>Thông tin thanh toán</h2>
                  </div>
                </div>
                <div className="order-detail-total-box">
                  <div className="summary-line"><span>Tạm tính</span><strong>{formatCurrency(order.subtotal)}</strong></div>
                  <div className="summary-line"><span>Phí vận chuyển</span><strong>{formatCurrency(order.shipping_fee)}</strong></div>
                  {Number(order.discount_amount) > 0 && <div className="summary-line"><span>Giảm giá{order.voucher_code ? ` · ${order.voucher_code}` : ''}</span><strong>−{formatCurrency(order.discount_amount)}</strong></div>}
                  {Number(order.shipping_discount_amount) > 0 && <div className="summary-line"><span>Giảm phí vận chuyển</span><strong>−{formatCurrency(order.shipping_discount_amount)}</strong></div>}
                  <div className="summary-line total"><span>Tổng thanh toán</span><strong>{formatCurrency(order.total_amount)}</strong></div>
                  {(Number(order.loyalty_points?.earned || 0) > 0 || (order.order_status !== 'completed' && order.payment_fully_paid && Number(order.loyalty_points?.estimated || 0) > 0)) && <div className="summary-line loyalty-order-points"><span>{Number(order.loyalty_points?.earned || 0) > 0 ? 'Điểm đã tích lũy' : 'Điểm dự kiến khi hoàn tất'}</span><strong>{Number(order.loyalty_points?.earned || order.loyalty_points?.estimated).toLocaleString('vi-VN')} điểm</strong></div>}
                </div>

                {cancellationReason && <p className="payment-muted" role="status">{cancellationReason}</p>}
                {(canDirectCancel || canRequestCancel) && (
                  <button className="btn btn-outline-custom w-100" type="button" onClick={() => setCancelConfirmOpen(true)}>
                    {canRequestCancel ? 'Gửi yêu cầu hủy đơn' : 'Hủy đơn hàng'}
                  </button>
                )}
              </section>
              <section className="order-detail-card payment-section order-detail-payment-card">
                <div className="order-detail-card-head">
                  <span className="order-detail-heading-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v5c0 1.7 3.6 3 8 3 1.2 0 2.4-.1 3.4-.4M4 11v5c0 1.7 3.6 3 8 3 1 0 2-.1 2.9-.3" /><path d="M17 14v6M20 17h-6" /></svg></span>
                  <div>
                    <span className="section-eyebrow">THANH TOÁN</span>
                    <h2>Tình trạng thanh toán</h2>
                  </div>
                </div>
                {order.payment_method ? (
                  <>
                    <div className="payment-info-grid order-detail-payment-grid">
                      <span>Phương thức</span><strong>{order.payment_method_label || PAYMENT_METHOD_LABELS[order.payment_method] || order.payment_method}</strong>
                      {order.next_payment_stage && <><span>{order.payment_method === 'cod' ? 'Thu khi nhận hàng' : 'Khoản cần thanh toán'}</span><strong>{formatCurrency(order.next_payment_amount)}</strong></>}
                      {order.payment_status_label && <><span>Trạng thái thanh toán</span><strong>{order.payment_status_label}</strong></>}
                      <span>Đã xác nhận</span><strong>{formatCurrency(order.paid_amount)}</strong>
                      <span>Còn phải trả</span><strong>{formatCurrency(order.remaining_amount)}</strong>
                    </div>
                    {order.deposit_required && (
                      <div className="order-deposit-note">
                        <span>Tiền cọc handmade</span>
                        <strong>{formatCurrency(order.deposit_amount)} · {order.deposit_paid ? 'Đã xác nhận' : 'Chưa xác nhận'}</strong>
                      </div>
                    )}
                    {order.cancel_request_status && order.cancel_request_status !== 'none' && (
                      <div className={`order-cancel-request-note is-${order.cancel_request_status}`}>
                        <span>Yêu cầu hủy đơn</span>
                        <strong>{order.cancel_request_status_label}</strong>
                        {order.cancel_request_reason && <p>Lý do: {order.cancel_request_reason}</p>}
                        {order.cancel_request_decision_note && <p>Phản hồi shop: {order.cancel_request_decision_note}</p>}
                      </div>
                    )}

                    {order.payments?.length > 0 && (
                      <details className="payment-history order-detail-payment-history">
                        <summary>Lịch sử thanh toán ({order.payments.length})</summary>
                        {order.payments.map((payment) => (
                          <p key={payment.id}>
                            {payment.payment_stage === 'deposit' ? 'Cọc' : payment.payment_stage === 'balance' ? 'Phần còn lại' : payment.payment_stage === 'full' ? 'Toàn bộ' : 'Khoản lịch sử'}: {formatCurrency(payment.amount)} — {payment.status_label}
                          </p>
                        ))}
                      </details>
                    )}
                  </>
                ) : canSelectPayment ? (
                  <div className="payment-choice-panel order-detail-payment-choice">
                    <p>{order.deposit_required ? 'Đơn Handmade đặt cọc 50% tiền hàng bằng chuyển khoản. Phí vận chuyển được thu cùng phần còn lại.' : 'Chọn phương thức thanh toán cho đơn hàng.'}</p>
                    <div className="payment-method-grid">
                      {paymentMethods.includes('cod') && <label className={`payment-method-card ${selectedPaymentMethod === 'cod' ? 'is-selected' : ''}`}>
                        <input type="radio" name="order_payment_method" value="cod" checked={selectedPaymentMethod === 'cod'} onChange={(event) => setPaymentMethod(event.target.value)} />
                        <span className="payment-method-title">{PAYMENT_METHOD_LABELS.cod}</span>
                        <span>Thanh toán khi nhận sản phẩm.</span>
                      </label>}
                      <label className={`payment-method-card ${selectedPaymentMethod === 'bank_transfer' ? 'is-selected' : ''}`}>
                        <input type="radio" name="order_payment_method" value="bank_transfer" checked={selectedPaymentMethod === 'bank_transfer'} onChange={(event) => setPaymentMethod(event.target.value)} />
                        <span className="payment-method-title">{PAYMENT_METHOD_LABELS.bank_transfer}</span>
                        <span>Chuyển khoản theo hướng dẫn của cửa hàng.</span>
                      </label>
                    </div>
                    <button className="btn btn-primary-custom w-100" type="button" onClick={savePaymentMethod} disabled={isSavingPayment}>
                      {isSavingPayment ? 'Đang lưu...' : 'Lưu phương thức thanh toán'}
                    </button>
                  </div>
                ) : null}
                {paymentReason && <p className="alert alert-warning" role="status">{paymentReason}</p>}
              </section>
              <section className="order-detail-card order-detail-support-card">
                <span className="order-detail-support-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 13v-2a8 8 0 0 1 16 0v2" /><path d="M4 12H3a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h3v-7H4ZM20 12h1a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3v-7h2ZM17 20a5 5 0 0 1-5 2" /></svg></span>
                <span className="section-eyebrow">CẦN HỖ TRỢ?</span>
                <h2>Shop luôn sẵn sàng hỗ trợ</h2>
                <p>Nếu cần trao đổi thêm về đơn hàng, xem thông tin liên hệ của cửa hàng.</p>
                <button type="button" className="order-detail-support-link" onClick={() => setContactDialogOpen(true)}>Thông tin liên hệ <span aria-hidden="true">→</span></button>
              </section>
              </div>
            </div>
            {recommendedProducts.length > 0 && (
              <section className="cart-recommend-section order-detail-recommend-section">
                <div className="home-section-head split order-detail-recommend-head">
                  <div>
                    <span>Sản phẩm gợi ý</span>
                    <h2>Bạn có thể cũng thích</h2>
                  </div>
                  <Link to="/products">Xem thêm sản phẩm</Link>
                </div>
                <div className="order-detail-recommend-grid">
                  {recommendedProducts.slice(0, 5).map((product) => {
                    const badge = getProductBadge(product)

                    return (
                    <article className="home-product-card home-product-card-new" key={product.id}>
                      <div className="home-product-image home-product-image-new order-recommend-image">
                        <Link to={`/products/${product.id}`} aria-label={`Xem ${product.name}`}>
                        {product.image_url ? (
                          <img src={getImageSrc(product.image_url)} alt={product.name} />
                        ) : (
                          <span>Len Handmade</span>
                        )}
                        </Link>
                        {badge && <small className="home-product-soldout">{badge}</small>}
                        <button
                          aria-label={product.is_favorited ? 'Bỏ yêu thích' : 'Thêm vào yêu thích'}
                          aria-pressed={Boolean(product.is_favorited)}
                          className={`home-product-favorite${product.is_favorited ? ' is-favorited' : ''}`}
                          type="button"
                          disabled={favoritingProductId === product.id}
                          onClick={(event) => handleToggleFavorite(event, product)}
                        >{product.is_favorited ? '♥ Đã thích' : '♡ Yêu thích'}</button>
                      </div>
                      <div className="home-product-info home-product-info-new">
                        <small>{product.category_name || 'Len Handmade'}</small>
                        <h3><Link to={`/products/${product.id}`}>{product.name}</Link></h3>
                        <div className="home-product-price-row">
                          <strong>{formatCurrency(product.price)}</strong>
                          <span>{getProductRatingText(product)}</span>
                        </div>
                        <div className="home-product-action-row order-detail-recommend-actions">
                          <button
                            className="home-cart-button"
                            type="button"
                            disabled={addingProductId === product.id || product.stock_quantity < 1}
                            onClick={() => handleAddToCart(product)}
                          >
                            {addingProductId === product.id ? 'Đang thêm…' : 'Thêm giỏ'}
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                  })}
                </div>
              </section>
            )}

            {reviewTarget && (
              <div className="review-modal-backdrop">
                <form className="review-modal" onSubmit={submitReview}>
                  <h2>Đánh giá của bạn</h2>
                  <p>{reviewTarget.product_name}</p>
                  <div className="review-star-picker" role="radiogroup" aria-label="Chọn số sao">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        className={Number(reviewForm.rating) >= value ? 'active' : ''}
                        key={value}
                        type="button"
                        onClick={() => setReviewForm((current) => ({ ...current, rating: value }))}
                      >
                        ★
                      </button>
                    ))}
                  </div>
                  <textarea
                    className="form-control"
                    maxLength="1000"
                    rows="5"
                    value={reviewForm.comment}
                    onChange={(event) => setReviewForm((current) => ({ ...current, comment: event.target.value }))}
                    placeholder="Nội dung đánh giá"
                  />
                  <div className="review-modal-actions">
                    <button className="btn btn-outline-custom" type="button" onClick={() => setReviewTarget(null)}>
                      Hủy
                    </button>
                    <button className="btn btn-primary-custom" type="submit" disabled={isSubmittingReview}>
                      {isSubmittingReview ? 'Đang gửi...' : 'Gửi đánh giá'}
                    </button>
                  </div>
                </form>
              </div>
            )}

            <ConfirmDialog
              open={cancelConfirmOpen}
              title={canRequestCancel ? 'Gửi yêu cầu hủy đơn Handmade?' : 'Hủy đơn hàng này?'}
              message={canRequestCancel ? 'Đơn đã có tiền cọc nên yêu cầu sẽ được gửi cho admin xử lý. Hệ thống không tự hoàn tiền.' : 'Sau khi hủy, shop sẽ dừng xử lý đơn và hoàn lại tồn kho nếu đơn có sản phẩm trong kho.'}
              confirmLabel={canRequestCancel ? 'Gửi yêu cầu' : 'Hủy đơn'}
              tone="danger"
              isLoading={isCancellingOrder}
              reasonLabel={canRequestCancel ? 'Lý do muốn hủy *' : ''}
              reasonPlaceholder="Ví dụ: Tôi muốn thay đổi mẫu hoặc thời gian nhận hàng."
              reasonValue={cancelReason}
              reasonRequired={canRequestCancel}
              onReasonChange={canRequestCancel ? setCancelReason : undefined}
              onCancel={() => {
                setCancelConfirmOpen(false)
                setCancelReason('')
              }}
              onConfirm={cancelOrder}
            />
            {contactDialogOpen && (
              <OrderContactDialog
                orderCode={order.order_code}
                onClose={() => setContactDialogOpen(false)}
              />
            )}
          </>
        )}
      </div>
    </section>
  )
}

export default OrderDetail








