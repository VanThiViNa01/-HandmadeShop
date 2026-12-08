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
import { recordRecommendationInteraction } from '../utils/recommendationContext'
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
    return 'Sau khi chuyển khoản, trạng thái sẽ tự cập nhật khi giao dịch được đối soát; nếu chưa cập nhật, cửa hàng sẽ kiểm tra thủ công.'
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
  if ((order.next_payment_method || order.payment_method) !== 'bank_transfer' || ['cancelled', 'canceled'].includes(order.order_status)) return null
  const legacy = order.ordinary_transfer
  if (legacy ? !legacy.can_pay : (!order.next_payment_stage || order.payment_blocked_reason)) return null
  const paymentAmount = legacy ? legacy.amount : order.next_payment_amount
  const report = order.transfer_report
  const isAwaitingShop = report?.report?.status === 'reported'
  const paymentHeading = order.next_payment_stage === 'deposit'
    ? 'Thanh toán tiền cọc'
    : order.next_payment_stage === 'balance'
      ? 'Thanh toán phần còn lại'
      : 'Thanh toán đơn hàng'

  return (
    <section className={`od-vietqr${isAwaitingShop ? ' is-awaiting' : ''}`} aria-labelledby="order-transfer-title">
      {isAwaitingShop ? (
        <div className="od-vietqr__awaiting" role="status">
          <span className="od-vietqr__awaiting-copy">
            <strong id="order-transfer-title">Đang chờ cửa hàng xác nhận</strong>
            <span>Đã gửi thông báo chuyển khoản. Trạng thái sẽ cập nhật khi cửa hàng xác nhận.</span>
            <small>Thời gian gửi: {formatDate(report.report.reported_at)} · {formatTime(report.report.reported_at)}</small>
          </span>
        </div>
      ) : (
        <>
          <div className="od-vietqr__body">
            <BankTransferQr amount={paymentAmount} content={order.order_code} config={order.bank_transfer_config} enableCopy />
          </div>
          <div className="od-vietqr__action">
            {report?.report?.status === 'not_received' && <p className="alert alert-warning order-transfer-report-warning" role="status">Cửa hàng chưa xác nhận nhận được tiền. Bạn có thể kiểm tra lại giao dịch rồi gửi thông báo lần nữa.</p>}
            <h2 id="order-transfer-title">{paymentHeading}</h2>
            <span>Số tiền cần thanh toán</span>
            <strong className="od-vietqr__amount">{formatCurrency(paymentAmount)}</strong>
            <p role="status">{order.bank_transfer_config?.mode === 'live'
              ? 'Giao dịch hợp lệ sẽ được xác nhận tự động.'
              : 'QR minh họa, không dùng để chuyển tiền thật.'}</p>
            {report?.available ? (
              <button className="btn btn-primary-custom od-vietqr__report" type="button"
                onClick={onReportTransfer} disabled={!report.can_report || isReportingTransfer}>
                {isReportingTransfer ? 'Đang gửi thông báo…' : 'Tôi đã chuyển khoản'}
              </button>
            ) : (
              <p className="order-transfer-report-unavailable" role="status">Tính năng thông báo chưa sẵn sàng.</p>
            )}
          </div>
        </>
      )}
    </section>
  )
}

function BankTransferPreview({ amount }) {
  return (
    <div className="od-balance-preview" aria-label="Bản xem trước VietQR">
      <div className="od-balance-preview__qr" aria-hidden="true"><span>VietQR</span></div>
      <div className="od-balance-preview__copy">
        <strong>Bản xem trước chuyển khoản</strong>
        <span>QR và thông tin ngân hàng sẽ mở sau khi bạn xác nhận phương thức.</span>
        <b>{formatCurrency(amount)}</b>
      </div>
    </div>
  )
}

function OrderDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [order, setOrder] = useState(null)
  const [recommendedProducts, setRecommendedProducts] = useState([])
  const [paymentMethod, setPaymentMethod] = useState('')
  const [isEditingBalanceMethod, setIsEditingBalanceMethod] = useState(false)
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
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false)
  const [isReordering, setIsReordering] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [isCancellingOrder, setIsCancellingOrder] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [toast, setToast] = useState(null)
  const lastOrderStatusRef = useRef(null)
  const printModalRef = useRef(null)
  const reviewModalRef = useRef(null)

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

  const showToast = (text, tone = 'success') => setToast({ text, tone })

  useEffect(() => {
    if (!toast) return undefined
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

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
      setPaymentMethod('')
      setIsEditingBalanceMethod(false)
      setMessage('Đã chọn phương thức thanh toán.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể chọn phương thức thanh toán.')
      if (requestError.response?.status === 409) {
        try { await loadOrder() } catch { /* Keep the current order view if a refresh also fails. */ }
        setIsEditingBalanceMethod(false)
        setPaymentMethod('')
      }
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
      recordRecommendationInteraction('cart', product.id, { notify: false })
      window.dispatchEvent(new Event('cartChanged'))
      showToast('Đã thêm sản phẩm vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
      showToast(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.', 'error')
    } finally {
      setAddingProductId(null)
    }
  }

  const copyOrderValue = async (label, value) => {
    if (value == null || String(value).trim() === '') return
    setError('')
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(String(value))
      } else {
        const input = document.createElement('textarea')
        input.value = String(value)
        input.setAttribute('readonly', '')
        input.style.position = 'fixed'
        input.style.opacity = '0'
        document.body.appendChild(input)
        input.select()
        const copied = document.execCommand('copy')
        input.remove()
        if (!copied) throw new Error('clipboard_unavailable')
      }
      showToast(`Đã sao chép ${label}.`)
    } catch {
      showToast(`Không thể sao chép ${label}. Vui lòng thử lại.`, 'error')
    }
  }

  const handleBuyAgain = async (items = []) => {
    if (!order || !items.length || isReordering) return
    setError('')
    setMessage('')
    setIsReordering(true)
    try {
      const response = await api.get('/products')
      const currentProducts = response.data.data || []
      const results = []
      for (const item of items) {
        const product = currentProducts.find((candidate) => Number(candidate.id) === Number(item.product_id))
        const requestedQuantity = Math.max(1, Number(item.quantity) || 1)
        if (!product || product.status !== 'active' || Number(product.stock_quantity || 0) < requestedQuantity) {
          results.push(false)
          continue
        }
        try {
          await api.post('/cart/items', { product_id: product.id, quantity: requestedQuantity })
          recordRecommendationInteraction('cart', product.id, { notify: false })
          results.push(true)
        } catch {
          results.push(false)
        }
      }
      const addedCount = results.filter(Boolean).length
      if (addedCount > 0) {
        window.dispatchEvent(new Event('cartChanged'))
        showToast(`${addedCount} sản phẩm còn kinh doanh đã được thêm vào giỏ hàng.`)
      }
      if (addedCount < items.length) {
        setError(addedCount > 0
          ? `${items.length - addedCount} sản phẩm không thể thêm do đã ngừng kinh doanh, hết hàng hoặc có lỗi. Các sản phẩm thêm thành công vẫn ở trong giỏ.`
          : 'Các sản phẩm này không còn kinh doanh hoặc đã hết hàng. Không có sản phẩm nào được thêm.')
        showToast(addedCount > 0 ? 'Một số sản phẩm không thể mua lại; xem thông báo để biết chi tiết.' : 'Không có sản phẩm nào được thêm vào giỏ hàng.', 'error')
      }
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể kiểm tra tình trạng sản phẩm để mua lại.')
      showToast('Không thể kiểm tra tình trạng sản phẩm để mua lại.', 'error')
    } finally {
      setIsReordering(false)
    }
  }

  useEffect(() => {
    if (!printPreviewOpen) return undefined
    const previousFocus = document.activeElement
    document.body.classList.add('order-print-preview-open')
    const modal = printModalRef.current
    const selector = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
    modal?.querySelector(selector)?.focus()
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setPrintPreviewOpen(false)
        return
      }
      if (event.key !== 'Tab' || !modal) return
      const focusable = [...modal.querySelectorAll(selector)]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.body.classList.remove('order-print-preview-open')
      document.removeEventListener('keydown', handleKeyDown)
      previousFocus?.focus?.()
    }
  }, [printPreviewOpen])

  useEffect(() => {
    if (!reviewTarget) return undefined
    const previousFocus = document.activeElement
    const modal = reviewModalRef.current
    const selector = 'button:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    modal?.querySelector(selector)?.focus()
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setReviewTarget(null)
        return
      }
      if (event.key !== 'Tab' || !modal) return
      const focusable = [...modal.querySelectorAll(selector)]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      previousFocus?.focus?.()
    }
  }, [reviewTarget])

  useEffect(() => {
    if (!contactDialogOpen && !cancelConfirmOpen) return undefined
    const previousFocus = document.activeElement
    const modal = document.querySelector(contactDialogOpen ? '.order-contact-dialog' : '.confirm-dialog')
    const selector = 'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    modal?.querySelector(selector)?.focus()
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !isCancellingOrder) {
        if (contactDialogOpen) setContactDialogOpen(false)
        else setCancelConfirmOpen(false)
        return
      }
      if (event.key !== 'Tab' || !modal) return
      const focusable = [...modal.querySelectorAll(selector)]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      previousFocus?.focus?.()
    }
  }, [contactDialogOpen, cancelConfirmOpen, isCancellingOrder])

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
  const preferredPaymentMethod = paymentMethod || order?.next_payment_method || order?.payment_method
  const selectedPaymentMethod = paymentMethods.includes(preferredPaymentMethod) ? preferredPaymentMethod : paymentMethods[0]
  const isHandmadeBalance = Boolean(order?.custom_request_id && order?.next_payment_stage === 'balance')
  const isEditingHandmadeBalance = Boolean(isHandmadeBalance && isEditingBalanceMethod && canSelectPayment)
  const currentPaymentMethod = order?.next_payment_stage
    ? order.next_payment_method || order.payment_method
    : order?.payments?.find((payment) => payment.payment_stage === 'balance')?.payment_method || order?.payment_method
  const customerOrderNote = getCustomerOrderNote(order?.note)
  const simulatedTransferConfirmed = order?.transfer_report?.report?.status === 'confirmed'
    && order.transfer_report.report.review_note?.startsWith('MANUAL_TRANSFER_SIMULATION:')
  const simulatedHandmadeBalance = order?.custom_request_id
    ? order.payments?.find((payment) => payment.payment_stage === 'balance'
      && payment.status === 'paid' && payment.is_simulated_confirmation)
    : null
  const showSimulationSuccess = Boolean(simulatedTransferConfirmed || simulatedHandmadeBalance)

  return (
    <section className="order-detail-page">
      <div className="order-detail-container">
        {isLoading && <div className="alert alert-light">Đang tải đơn hàng...</div>}
        {!order && error && <div className="alert alert-danger" role="alert">{error}</div>}
        {!order && message && !showSimulationSuccess && <div className="alert alert-success" role="status" aria-live="polite">{message}</div>}
        {toast && <div className={`order-detail-toast is-${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'} aria-live="polite">{toast.text}</div>}

        {order && (
          <>
            <div className="order-detail-shell">
            <nav className="od-breadcrumb" aria-label="breadcrumb">
              <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span><Link to="/orders" className="od-back-link">Đơn hàng của tôi</Link><span aria-hidden="true">/</span><span aria-current="page">Chi tiết đơn hàng</span>
            </nav>

            {error && <div className="od-inline-feedback is-error" role="alert">{error}</div>}
            {message && !showSimulationSuccess && <div className="od-inline-feedback" role="status" aria-live="polite">{message}</div>}
            {showSimulationSuccess && <div className="od-inline-feedback is-success" role="status">
              <strong>Thanh toán thành công</strong>
              <span>Cảm ơn bạn! Đơn hàng đang được chuẩn bị để giao đến bạn.</span>
              {simulatedHandmadeBalance ? (
                <small>Đã cọc {formatCurrency(order.deposit_amount)} · Phần còn lại {formatCurrency(simulatedHandmadeBalance.amount)} · Đã thanh toán {formatCurrency(order.paid_amount)} · {formatDate(simulatedHandmadeBalance.paid_at)} {formatTime(simulatedHandmadeBalance.paid_at)}</small>
              ) : (
                <small>Số tiền {formatCurrency(order.transfer_report.report.amount_snapshot)} · Xác nhận {formatDate(order.transfer_report.report.reviewed_at)} {formatTime(order.transfer_report.report.reviewed_at)}</small>
              )}
            </div>}

            <div className="od-header">
              <div>
                <h1>Chi tiết đơn hàng</h1>
                <p className="od-meta"><strong>{order.order_code}</strong><button type="button" className="od-copy-code" onClick={() => copyOrderValue('mã đơn hàng', order.order_code)} aria-label={`Sao chép mã đơn hàng ${order.order_code}`}><svg aria-hidden="true" viewBox="0 0 16 16" fill="none"><rect x="5" y="5" width="8" height="9" rx="1"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v7A1.5 1.5 0 0 0 3.5 12H5"/></svg><span>Sao chép mã</span></button><span>Đặt ngày {formatDate(order.created_at)} · {formatTime(order.created_at)}</span></p>
              </div>
              <aside className={`od-status ${getOrderStatusClass(order.order_status)}`}>
                <span>Trạng thái đơn hàng</span>
                <strong>{order.order_status_label}</strong>
              </aside>
            </div>

            {order.custom_request_id && (
              <div className="od-handmade-reference">
                <span>Đơn hàng từ yêu cầu Handmade {order.custom_request_code}</span>
              <Link className="od-inline-link" to={`/custom-requests/${order.custom_request_id}`}>Xem yêu cầu Handmade</Link>
              </div>
            )}

            <section className={`od-progress ${['cancelled', 'canceled'].includes(order.order_status) ? 'is-cancelled' : ''}`}>
              <div className="od-section-heading">
                <div>
                  <h2>{['cancelled', 'canceled'].includes(order.order_status) ? 'Đơn hàng đã hủy' : 'Hành trình đơn hàng'}</h2>
                </div>
              </div>
              {handmadeProgress?.cancelled ? (
                <div className="od-cancelled-banner" role="status">
                  <span aria-hidden="true">×</span>
                  <div><strong>Đơn hàng handmade đã hủy</strong><small>Tiến độ sản xuất đã dừng.</small></div>
                </div>
              ) : ['cancelled', 'canceled'].includes(order.order_status) ? (
                <div className="od-cancelled-banner" role="status">
                  <span aria-hidden="true">×</span>
                  <div><strong>Đơn hàng này đã được hủy</strong><small>{getTimelineMessage(order)}</small></div>
                </div>
              ) : handmadeProgress ? (
                <>
                  <div className="od-progress-steps is-handmade">
                    {handmadeProgress.steps.map((step, index) => (
                      <div className={`od-progress-step ${step.isDone ? 'is-done' : ''} ${step.isCurrent ? 'is-current' : ''}`} key={step.key}>
                        <b><OrderProgressIcon stepKey={step.key} /></b>
                        <span>{step.label}</span>
                        {index === 0 && <small>{formatDate(order.created_at)} · {formatTime(order.created_at)}</small>}
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="od-progress-steps">
                    {ordinaryProgress?.steps.map((step, index) => (
                      <div className={`od-progress-step ${step.isDone ? 'is-done' : ''} ${step.isCurrent ? 'is-current' : ''}`} key={step.key}>
                        <b><OrderProgressIcon stepKey={step.key} /></b>
                        <span>{step.label}</span>
                        {index === 0 && <small>{formatDate(order.created_at)} · {formatTime(order.created_at)}</small>}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>

            {isHandmadeBalance && (isEditingHandmadeBalance ? (
              <section className="od-section od-payment-choice od-handmade-balance-choice" aria-label="Phương thức thanh toán phần còn lại">
                <p>Chọn cách thanh toán {formatCurrency(order.next_payment_amount)} còn lại. Phí vận chuyển đã được tính trong khoản này.</p>
                <div className="od-payment-methods">
                  <label className={`od-payment-method ${selectedPaymentMethod === 'bank_transfer' ? 'is-selected' : ''}`}>
                    <input type="radio" name="order_balance_payment_method" value="bank_transfer" checked={selectedPaymentMethod === 'bank_transfer'} onChange={(event) => setPaymentMethod(event.target.value)} />
                    <span className="od-payment-method-title">Chuyển khoản ngân hàng</span>
                    <span>Thanh toán qua VietQR; giao dịch hợp lệ được xác nhận tự động.</span>
                  </label>
                  <label className={`od-payment-method ${selectedPaymentMethod === 'cod' ? 'is-selected' : ''}`}>
                    <input type="radio" name="order_balance_payment_method" value="cod" checked={selectedPaymentMethod === 'cod'} onChange={(event) => setPaymentMethod(event.target.value)} />
                    <span className="od-payment-method-title">Thanh toán khi nhận hàng (COD)</span>
                    <span>{`Thu ${formatCurrency(order.next_payment_amount)} khi giao hàng.`}</span>
                  </label>
                </div>
                {selectedPaymentMethod === 'bank_transfer' ? <BankTransferPreview amount={order.next_payment_amount} /> : (
                  <div className="od-balance-cod" role="status"><span>Số tiền thu khi giao hàng</span><strong>{formatCurrency(order.next_payment_amount)}</strong></div>
                )}
                <button className="btn btn-primary-custom" type="button" onClick={savePaymentMethod} disabled={isSavingPayment || selectedPaymentMethod === currentPaymentMethod}>
                  {isSavingPayment ? 'Đang lưu...' : 'Xác nhận phương thức'}
                </button>
              </section>
            ) : (
              <section className="od-handmade-balance-confirmed" aria-label="Phương thức thanh toán phần còn lại đã xác nhận">
                <div><span>Phương thức đã xác nhận</span><strong>{PAYMENT_METHOD_LABELS[currentPaymentMethod] || currentPaymentMethod || 'Chưa chọn'}</strong></div>
                {currentPaymentMethod === 'cod' && <div><span>Số tiền thu khi giao hàng</span><strong>{formatCurrency(order.next_payment_amount)}</strong></div>}
                {canSelectPayment && <button type="button" className="od-payment-change-button" onClick={() => {
                  setPaymentMethod(currentPaymentMethod || 'bank_transfer')
                  setIsEditingBalanceMethod(true)
                }}>Thay đổi phương thức</button>}
                {order.payment_method_change_blocked_reason && <p role="status">{order.payment_method_change_blocked_reason}</p>}
              </section>
            ))}

            {isHandmadeBalance && !isEditingHandmadeBalance && currentPaymentMethod === 'bank_transfer' && (
              order.payment_method_change_blocked_reason
                ? <p className="od-balance-reconciliation" role="status">Khoản chuyển khoản đang được đối soát. QR tạm ẩn để tránh thanh toán lặp.</p>
                : <BankTransferGuide order={order} onReportTransfer={reportTransfer} isReportingTransfer={isReportingTransfer} />
            )}
            {isHandmadeBalance && !isEditingHandmadeBalance && currentPaymentMethod === 'cod' && (
              <div className="od-balance-cod" role="status"><span>Số tiền thu khi giao hàng</span><strong>{formatCurrency(order.next_payment_amount)}</strong></div>
            )}
            {!isHandmadeBalance && <BankTransferGuide order={order} onReportTransfer={reportTransfer} isReportingTransfer={isReportingTransfer} />}

            <div className="order-detail-main">
              <div className="order-detail-left">
              <section className="od-section od-products-section">
                <div className="od-section-heading">
                  <div>
                    <h2>Sản phẩm trong đơn</h2>
                  </div>
                  <strong>{order.items?.length || 0} món</strong>
                </div>

                <div className="od-product-list">
                  {order.items.map((item) => (
                    <div className="od-product-row" key={item.id}>
                      <Link className="od-product-image" to={item.product_id ? `/products/${item.product_id}` : `/orders/${order.id}`}>
                        {item.image_url ? <img src={getImageSrc(item.image_url)} alt={item.product_name} /> : <span>LH</span>}
                      </Link>
                      <div className="od-product-info">
                        <strong>{item.product_name}</strong>
                        <span>{item.quantity} × {formatCurrency(item.price)} <small>đơn giá</small></span>
                        {item.variant_name && <span>Phân loại: {item.variant_name}</span>}
                        {item.variant_label && <span>{item.variant_label}</span>}
                        {item.product_id && <button className="od-buy-again-item" type="button" disabled={isReordering || addingProductId === item.product_id} onClick={() => handleBuyAgain([item])}>{isReordering ? 'Đang kiểm tra…' : 'Mua lại sản phẩm'}</button>}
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
                      <strong className="od-product-subtotal"><small>Thành tiền</small>{formatCurrency(item.subtotal)}</strong>
                    </div>
                  ))}
                </div>
              </section>

              <section className="od-section">
                <div className="od-section-heading">
                  <div>
                    <h2>Thông tin giao hàng</h2>
                  </div>
                </div>
                <div className="od-info-list">
                  <p><strong>Người nhận</strong><span>{order.receiver_name}</span></p>
                  <p><strong>Số điện thoại</strong><span>{order.receiver_phone}</span></p>
                  <p><strong>Địa chỉ</strong><span>{order.shipping_address}</span></p>
                </div>
              </section>

              <details className="od-section od-shipping-history od-shipping-accordion">
                <summary>Cập nhật vận chuyển</summary>
                {['shipping', 'delivering', 'delivered', 'completed'].includes(order.order_status) ? (
                  <div className="od-shipping-current" role="status">
                    <span className="od-shipping-marker" aria-hidden="true"><OrderProgressIcon stepKey={order.order_status === 'delivering' ? 'shipping' : order.order_status} /></span>
                    <div><strong>{order.order_status_label}</strong><p>{getTimelineMessage(order)}</p></div>
                  </div>
                ) : ['cancelled', 'canceled'].includes(order.order_status) ? (
                  <p className="od-shipping-empty">Đơn đã hủy nên không có cập nhật vận chuyển.</p>
                ) : <p className="od-shipping-empty">Cập nhật vận chuyển sẽ xuất hiện sau khi đơn được bàn giao.</p>}
                {(order.tracking_number || order.shipping_code || order.carrier) && <div className="od-shipping-metadata">
                  {order.carrier && <p><strong>Đơn vị vận chuyển</strong><span>{order.carrier}</span></p>}
                  {(order.tracking_number || order.shipping_code) && <p><strong>Mã vận đơn</strong><span>{order.tracking_number || order.shipping_code}<button type="button" onClick={() => copyOrderValue('mã vận đơn', order.tracking_number || order.shipping_code)}>Sao chép</button></span></p>}
                </div>}
                {Array.isArray(order.shipping_history) && order.shipping_history.map((entry, index) => <p key={entry.id || `${entry.created_at}-${index}`}><strong>{entry.status_label || entry.status}</strong><span>{entry.description || entry.note}</span><small>{formatDate(entry.created_at)} · {formatTime(entry.created_at)}</small></p>)}
              </details>

              {customerOrderNote && <details className="od-section od-order-note"><summary>Ghi chú đơn hàng</summary><p>{customerOrderNote}</p></details>}
              </div>

              <div className="order-detail-right">
              <section className="od-section od-financial-section">
                <div className="od-section-heading"><h2>Tổng kết chi phí</h2></div>
                <div className="od-summary-list">
                  <div className="od-summary-line"><span>Tạm tính</span><strong>{formatCurrency(order.subtotal)}</strong></div>
                  {Number(order.discount_amount) > 0 && <div className="od-summary-line"><span>Giảm giá{order.voucher_code ? ` · ${order.voucher_code}` : ''}</span><strong>−{formatCurrency(order.discount_amount)}</strong></div>}
                  <div className="od-summary-line"><span>Phí vận chuyển</span><strong>{formatCurrency(order.shipping_fee)}</strong></div>
                  {Number(order.shipping_discount_amount) > 0 && <div className="od-summary-line"><span>Giảm phí vận chuyển</span><strong>−{formatCurrency(order.shipping_discount_amount)}</strong></div>}
                  <div className="od-summary-line is-total"><span>Tổng thanh toán</span><strong>{formatCurrency(order.total_amount)}</strong></div>
                  {(Number(order.loyalty_points?.earned || 0) > 0 || (order.order_status !== 'completed' && order.payment_fully_paid && Number(order.loyalty_points?.estimated || 0) > 0)) && <div className="od-summary-line"><span>{Number(order.loyalty_points?.earned || 0) > 0 ? 'Điểm đã tích lũy' : 'Điểm dự kiến khi hoàn tất'}</span><strong>{Number(order.loyalty_points?.earned || order.loyalty_points?.estimated).toLocaleString('vi-VN')} điểm</strong></div>}
                </div>
              </section>
              <section className="od-section od-payment-section">
                <div className="od-section-heading">
                  <div>
                    <h2>Tình trạng thanh toán</h2>
                  </div>
                </div>
                {order.payment_method ? (
                  <>
                    <div className="od-payment-info">
                      <span>Phương thức{order.deposit_required && order.next_payment_stage === 'balance' ? ' phần còn lại' : ''}</span><strong>{PAYMENT_METHOD_LABELS[currentPaymentMethod] || currentPaymentMethod || order.payment_method_label || 'Chưa chọn'}</strong>
                      {order.next_payment_stage && <><span>{currentPaymentMethod === 'cod' ? 'Thu khi nhận hàng' : 'Khoản cần thanh toán'}</span><strong>{formatCurrency(order.next_payment_amount)}</strong></>}
                      {order.payment_status_label && <><span>Trạng thái thanh toán</span><strong>{order.payment_status_label}</strong></>}
                      <span>Đã xác nhận</span><strong>{formatCurrency(order.paid_amount)}</strong>
                      <span>Còn phải trả</span><strong>{formatCurrency(order.remaining_amount)}</strong>
                    </div>
                    {order.deposit_required && (
                      <div className="od-payment-note">
                        <span>Tiền cọc handmade</span>
                        <strong>{formatCurrency(order.deposit_amount)} · {order.deposit_paid ? 'Đã xác nhận' : 'Chưa xác nhận'}</strong>
                      </div>
                    )}
                    {order.cancel_request_status && order.cancel_request_status !== 'none' && (
                      <div className={`od-payment-note is-${order.cancel_request_status}`}>
                        <span>Yêu cầu hủy đơn</span>
                        <strong>{order.cancel_request_status_label}</strong>
                        {order.cancel_request_reason && <p>Lý do: {order.cancel_request_reason}</p>}
                        {order.cancel_request_decision_note && <p>Phản hồi shop: {order.cancel_request_decision_note}</p>}
                      </div>
                    )}

                  </>
                ) : canSelectPayment && !isHandmadeBalance ? (
                    <div className="od-payment-choice">
                    <p>{order.deposit_required
                      ? order.next_payment_stage === 'balance'
                        ? 'Tiền cọc đã được xác nhận. Chọn chuyển khoản hoặc thanh toán phần còn lại khi nhận hàng; phí vận chuyển đã tính trong số tiền còn lại.'
                        : 'Tiền cọc là 50% giá trị sản phẩm, thanh toán bằng chuyển khoản. Phí vận chuyển được thu cùng phần còn lại.'
                      : 'Chọn phương thức thanh toán cho đơn hàng.'}</p>
                    <div className="od-payment-methods">
                      {paymentMethods.includes('cod') && <label className={`od-payment-method ${selectedPaymentMethod === 'cod' ? 'is-selected' : ''}`}>
                        <input type="radio" name="order_payment_method" value="cod" checked={selectedPaymentMethod === 'cod'} onChange={(event) => setPaymentMethod(event.target.value)} />
                        <span className="od-payment-method-title">{PAYMENT_METHOD_LABELS.cod}</span>
                        <span>{order.deposit_required && order.next_payment_stage === 'balance'
                          ? `Thu phần còn lại khi nhận hàng: ${formatCurrency(order.next_payment_amount)}.`
                          : 'Thanh toán khi nhận sản phẩm.'}</span>
                      </label>}
                      <label className={`od-payment-method ${selectedPaymentMethod === 'bank_transfer' ? 'is-selected' : ''}`}>
                        <input type="radio" name="order_payment_method" value="bank_transfer" checked={selectedPaymentMethod === 'bank_transfer'} onChange={(event) => setPaymentMethod(event.target.value)} />
                        <span className="od-payment-method-title">{PAYMENT_METHOD_LABELS.bank_transfer}</span>
                        <span>Chuyển khoản theo hướng dẫn của cửa hàng.</span>
                      </label>
                    </div>
                    <button className="btn btn-primary-custom" type="button" onClick={savePaymentMethod} disabled={isSavingPayment}>
                      {isSavingPayment ? 'Đang lưu...' : 'Lưu phương thức thanh toán'}
                    </button>
                  </div>
                ) : null}
                {paymentReason && <p className="alert alert-warning" role="status">{paymentReason}</p>}
              </section>
              {order.payments?.length > 0 && <details className="od-section od-payment-history"><summary>Lịch sử thanh toán ({order.payments.length})</summary>{order.payments.map((payment) => <p key={payment.id}>{payment.payment_stage === 'deposit' ? 'Cọc' : payment.payment_stage === 'balance' ? 'Phần còn lại' : payment.payment_stage === 'full' ? 'Toàn bộ' : 'Khoản lịch sử'} · {payment.method_label || PAYMENT_METHOD_LABELS[payment.payment_method] || payment.payment_method}: {formatCurrency(payment.amount)} — {payment.status_label}</p>)}</details>}
              </div>
            </div>

            <div className="od-footer">
              <div className="od-footer-actions">
                <button className="btn btn-outline-custom" type="button" onClick={() => setPrintPreviewOpen(true)}>In thông tin</button>
                <button className="btn btn-outline-custom" type="button" onClick={() => setContactDialogOpen(true)}>Hỗ trợ</button>
                <button className="btn btn-outline-custom" type="button" disabled={isReordering || !order.items?.some((item) => item.product_id)} onClick={() => handleBuyAgain(order.items || [])}>
                  {isReordering ? 'Đang kiểm tra sản phẩm…' : 'Mua lại đơn hàng'}
                </button>
                {cancellationReason && <p role="status">{cancellationReason}</p>}
                {(canDirectCancel || canRequestCancel) && (
                  <button className="btn btn-outline-custom od-cancel-action" type="button" onClick={() => setCancelConfirmOpen(true)}>
                    {canRequestCancel ? 'Gửi yêu cầu hủy đơn' : 'Hủy đơn hàng'}
                  </button>
                )}
              </div>
            </div>
            </div>
            {recommendedProducts.length > 0 && (
              <section className="od-recommendations">
                <div className="od-recommendations-heading">
                  <div>
                    <h2>Có thể bạn sẽ thích</h2>
                  </div>
                  <Link className="od-inline-link" to="/products">Xem thêm sản phẩm</Link>
                </div>
                <div className="od-recommendation-grid">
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
                        <div className="home-product-action-row od-recommendation-actions">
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
                <form className="review-modal" onSubmit={submitReview} role="dialog" aria-modal="true" aria-labelledby="order-review-title" ref={reviewModalRef}>
                  <h2 id="order-review-title">Đánh giá của bạn</h2>
                  <p>{reviewTarget.product_name}</p>
                  <div className="review-star-picker" role="radiogroup" aria-label="Chọn số sao" onKeyDown={(event) => {
                    if (!['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(event.key)) return
                    event.preventDefault()
                    const direction = ['ArrowRight', 'ArrowUp'].includes(event.key) ? 1 : -1
                    const nextRating = Math.min(5, Math.max(1, Number(reviewForm.rating) + direction))
                    setReviewForm((current) => ({ ...current, rating: nextRating }))
                    reviewModalRef.current?.querySelector(`[data-rating="${nextRating}"]`)?.focus()
                  }}>
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        className={Number(reviewForm.rating) >= value ? 'active' : ''}
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={Number(reviewForm.rating) === value}
                        tabIndex={Number(reviewForm.rating) === value ? 0 : -1}
                        data-rating={value}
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

            {printPreviewOpen && (
              <div className="order-print-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setPrintPreviewOpen(false) }}>
                <section className="order-print-modal" role="dialog" aria-modal="true" aria-labelledby="order-print-title" ref={printModalRef}>
                  <div className="order-print-modal-actions">
                    <button type="button" onClick={() => setPrintPreviewOpen(false)}>Đóng</button>
                    <button type="button" className="is-primary" onClick={() => window.print()}>In / Lưu PDF</button>
                  </div>
                  <article className="order-print-sheet" id="order-print-sheet">
                    <img className="order-print-logo" src="/images/logo-len-nha-minh.webp" alt="Len Nhà Mình · Handmade with love" width="2172" height="724" />
                    <p className="order-print-brand">LEN NHÀ MÌNH · HANDMADE</p>
                    <h2 id="order-print-title">Thông tin đơn hàng</h2>
                    <div className="order-print-meta"><p><strong>Mã đơn</strong><span>{order.order_code}</span></p><p><strong>Ngày đặt</strong><span>{formatDate(order.created_at)} · {formatTime(order.created_at)}</span></p><p><strong>Trạng thái đơn hàng</strong><span>{order.order_status_label}</span></p><p><strong>Phương thức thanh toán</strong><span>{order.payment_method_label || PAYMENT_METHOD_LABELS[order.payment_method] || 'Chưa chọn'}</span></p><p><strong>Trạng thái thanh toán</strong><span>{order.payment_status_label || 'Chưa cập nhật'}</span></p></div>
                    <h3>Sản phẩm</h3>
                    <table><thead><tr><th>Sản phẩm</th><th>Số lượng</th><th>Đơn giá</th><th>Thành tiền</th></tr></thead><tbody>{order.items.map((item) => <tr key={item.id}><td>{item.product_name}</td><td>{item.quantity}</td><td>{formatCurrency(item.price)}</td><td>{formatCurrency(item.subtotal)}</td></tr>)}</tbody></table>
                    <h3>Người nhận</h3>
                    <p>{order.receiver_name} · {order.receiver_phone}</p><p>{order.shipping_address}</p>
                    <div className="order-print-totals"><p><span>Tạm tính</span><strong>{formatCurrency(order.subtotal)}</strong></p><p><span>Phí vận chuyển</span><strong>{formatCurrency(order.shipping_fee)}</strong></p>{Number(order.discount_amount) > 0 && <p><span>Giảm giá{order.voucher_code ? ` · ${order.voucher_code}` : ''}</span><strong>−{formatCurrency(order.discount_amount)}</strong></p>}{Number(order.shipping_discount_amount) > 0 && <p><span>Giảm phí vận chuyển</span><strong>−{formatCurrency(order.shipping_discount_amount)}</strong></p>}<p className="is-total"><span>Tổng thanh toán</span><strong>{formatCurrency(order.total_amount)}</strong></p><p><span>Đã thanh toán</span><strong>{formatCurrency(order.paid_amount)}</strong></p><p><span>Còn phải trả</span><strong>{formatCurrency(order.remaining_amount)}</strong></p></div>
                    <p className="order-print-disclaimer">Phiếu thông tin đơn hàng · Không phải hóa đơn VAT</p>
                  </article>
                </section>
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








