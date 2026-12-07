import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import ConfirmDialog from '../components/ConfirmDialog'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { getPaymentMethodLabel, getPaymentStatusLabel } from '../constants/payment'
import { getOrderNextAction } from '../utils/orderActions'
import './AdminOrderDetail.css'

const OrderDeliveryMap = lazy(() => import('../components/OrderDeliveryMap'))

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const formatDate = (value) => value ? new Date(value).toLocaleString('vi-VN') : 'Chưa có'

const statusOptions = [
  { value: 'pending', label: 'Chờ xác nhận' },
  { value: 'confirmed', label: 'Chờ lấy hàng' },
  { value: 'processing', label: 'Đang chuẩn bị' },
  { value: 'ready', label: 'Sẵn sàng giao hàng' },
  { value: 'shipping', label: 'Đang giao hàng' },
  { value: 'delivered', label: 'Đã giao hàng' },
  { value: 'completed', label: 'Hoàn thành' },
  { value: 'cancelled', label: 'Đã hủy' },
]

const handmadeStatusLabels = {
  pending: 'Chờ xác nhận đơn',
  confirmed: 'Chờ thực hiện',
  processing: 'Đang làm sản phẩm handmade',
  ready: 'Sản phẩm đã hoàn thiện',
  shipping: 'Đang giao hàng',
  delivered: 'Đã giao hàng',
  completed: 'Hoàn thành đơn hàng',
  cancelled: 'Đã hủy',
}

function AdminOrderDetail() {
  const { id } = useParams()
  const [order, setOrder] = useState(null)
  const [orderStatus, setOrderStatus] = useState('pending')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [isConfirmingPayment, setIsConfirmingPayment] = useState(false)
  const [paymentConfirm, setPaymentConfirm] = useState(null)
  const [cancelDecision, setCancelDecision] = useState(null)
  const [cancelDecisionReason, setCancelDecisionReason] = useState('')
  const [isResolvingCancel, setIsResolvingCancel] = useState(false)
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false)
  const [showDeliveryLocation, setShowDeliveryLocation] = useState(false)
  const refreshingRef = useRef(false)
  const pendingHandmadeBalance = order?.payments?.find((payment) => payment.payment_stage === 'balance'
    && payment.status !== 'paid')
  const handmadeBalanceUsesCod = Boolean(order?.custom_request_id && pendingHandmadeBalance?.payment_method === 'cod')

  const loadOrder = useCallback(async () => {
    const response = await api.get(`/orders/admin/${id}`)
    setOrder(response.data.data)
    setOrderStatus(response.data.data.order_status)
  }, [id])

  const refreshDetails = useCallback(async () => {
    if (refreshingRef.current) return
    refreshingRef.current = true
    try {
      await loadOrder()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể cập nhật đơn hàng.')
    } finally {
      refreshingRef.current = false
    }
  }, [loadOrder])

  useEffect(() => {
    refreshDetails().catch((requestError) => {
      setError(requestError.response?.data?.message || 'Không thể tải đơn hàng.')
    })
  }, [refreshDetails])

  useEffect(() => {
    let active = true
    const refresh = async () => {
      if (!active || document.visibilityState !== 'visible') return
      await refreshDetails()
    }
    const timer = window.setInterval(refresh, 20000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [refreshDetails])

  const updateStatus = async (nextStatus = orderStatus) => {
    if (isUpdatingStatus) return
    setError('')
    setMessage('')
    setIsUpdatingStatus(true)

    try {
      const response = await api.patch(`/orders/admin/${id}/status`, {
        order_status: nextStatus,
      })
      setOrder(response.data.data)
      setOrderStatus(response.data.data.order_status)
      setMessage('Cập nhật trạng thái thành công.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể cập nhật trạng thái.')
      if (requestError.response?.status === 409) await loadOrder().catch(() => {})
    } finally {
      setIsUpdatingStatus(false)
    }
  }

  const getOrderStatusLabel = (status) => order?.custom_request_id
    ? handmadeStatusLabels[status] || status
    : status === 'pending' && order?.payment_method === 'bank_transfer' && ['pending', 'unpaid'].includes(order?.payment_status)
      ? 'Chờ thanh toán'
    : statusOptions.find((item) => item.value === status)?.label || status

  const getOrderPaymentStatusLabel = (paymentStatus = order?.payment_status) =>
    !order?.custom_request_id && order?.order_status === 'pending' && order?.payment_method === 'bank_transfer'
      && ['pending', 'unpaid'].includes(order?.payment_status) && ['pending', 'unpaid'].includes(paymentStatus)
      ? 'Chờ thanh toán'
      : getPaymentStatusLabel(paymentStatus)

  const confirmPayment = async () => {
    if (!paymentConfirm) return
    try {
      setError('')
      setMessage('')
      setIsConfirmingPayment(true)
      const response = paymentConfirm.legacy
        ? await api.patch(`/orders/admin/${id}/ordinary-transfer/confirm`, { payment_id: paymentConfirm.paymentId, expected_amount: paymentConfirm.amount })
        : await api.patch(`/orders/admin/${id}/payment/confirm`, { payment_scope: paymentConfirm.scope, amount: paymentConfirm.amount, expected_paid_amount: paymentConfirm.paidBefore, confirmation_key: paymentConfirm.key })
      if (paymentConfirm.legacy) await loadOrder()
      else setOrder(response.data.data)
      setPaymentConfirm(null)
      setMessage(response.data.message || 'Đã xác nhận thanh toán.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể xác nhận thanh toán. Hãy gửi lại để kiểm tra cùng lần xác nhận.')
      if (requestError.response?.status === 409) {
        setPaymentConfirm(null)
        await loadOrder().catch(() => {})
      }
    } finally {
      setIsConfirmingPayment(false)
    }
  }

  const getConfirmPaymentText = () => {
    if (order?.transfer_report?.report?.status === 'reported') return 'Xác nhận đã nhận tiền'
    if (order?.ordinary_transfer?.can_confirm) return 'Xác nhận đã thực nhận tiền chuyển khoản'
    if (order?.next_payment_stage === 'deposit') return 'Xác nhận đã nhận cọc 50%'
    if (order?.next_payment_stage === 'balance' && pendingHandmadeBalance?.payment_method === 'cod') return 'Xác nhận đã thu COD phần còn lại'
    if (order?.next_payment_stage === 'balance') return 'Xác nhận đã nhận phần còn lại'
    return 'Xác nhận đã nhận thanh toán'
  }

  const markTransferNotReceived = async () => {
    const report = order?.transfer_report?.report
    if (!report || report.status !== 'reported' || isConfirmingPayment) return
    setError('')
    setMessage('')
    setIsConfirmingPayment(true)
    try {
      const response = await api.patch(`/orders/admin/transfer-reports/${report.id}/not-received`)
      await loadOrder()
      setMessage(response.data.message || 'Đã ghi nhận chưa nhận được tiền.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể xử lý báo chuyển khoản.')
      await loadOrder().catch(() => {})
    } finally {
      setIsConfirmingPayment(false)
    }
  }

  const openPaymentConfirm = () => {
    if (order.payment_method === 'cod' && order.order_status !== 'shipping') return
    if (order.ordinary_transfer?.can_confirm) {
      setPaymentConfirm({ legacy: true, paymentId: order.ordinary_transfer.payment_id, amount: order.ordinary_transfer.amount,
        title: 'Xác nhận thực nhận tiền chuyển khoản?',
        message: `Chỉ xác nhận khi đã kiểm tra thực nhận ${formatCurrency(order.ordinary_transfer.amount)} cho đơn ${order.order_code}. Mã QR không xác nhận tiền đã nhận.` })
      return
    }
    if (!order.next_payment_stage || order.payment_blocked_reason) return
    const paymentScope = order.next_payment_stage
    const amount = order.next_payment_amount
    setPaymentConfirm({
      scope: paymentScope, amount, paidBefore: order.paid_amount,
      key: crypto.randomUUID(),
      title: paymentScope === 'deposit' ? 'Xác nhận tiền cọc?' : paymentScope === 'balance' ? 'Xác nhận phần còn lại?' : 'Xác nhận thanh toán?',
      message: `Chỉ xác nhận khi shop đã thực nhận ${formatCurrency(amount)} cho đơn ${order.order_code}.`,
    })
  }

  const resolveCancelRequest = async () => {
    if (!cancelDecision) return

    try {
      setError('')
      setMessage('')
      setIsResolvingCancel(true)
      const response = await api.patch(`/orders/admin/${id}/cancel-request`, {
        decision: cancelDecision,
        reason: cancelDecisionReason,
      })
      setOrder(response.data.data)
      setOrderStatus(response.data.data.order_status)
      setCancelDecision(null)
      setCancelDecisionReason('')
      setMessage(response.data.message || 'Đã xử lý yêu cầu hủy đơn.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể xử lý yêu cầu hủy đơn.')
    } finally {
      setIsResolvingCancel(false)
    }
  }

  const sepayReconciledReport = order?.transfer_report?.report?.reconciliation_source === 'sepay'
  const sepayEvents = order?.sepay_events?.events || []
  const isBankTransferOrder = order?.payment_method === 'bank_transfer'

  return (
    <section className="admin-page admin-order-detail-page">
        {error && <div className="alert alert-danger">{error}</div>}
        {message && <div className="alert alert-success">{message}</div>}

        {order && (
          <>
            <div className="admin-heading">
              <Link className="text-action" to="/admin/orders">Quay lại đơn hàng</Link>
              <h1>{order.order_code}</h1>
              <span className={`admin-order-status-chip is-${order.order_status || 'pending'}`}>
                <i />{getOrderStatusLabel(order.order_status)}
              </span>
              <p>{order.customer_name} - {order.customer_email}</p>
              {order.custom_request_id && (
                <div className="custom-order-source">
                  <span>Đơn hàng từ yêu cầu Handmade {order.custom_request_code}</span>
                  <Link className="text-action" to={`/admin/custom-requests/${order.custom_request_id}`}>Xem yêu cầu Handmade</Link>
                </div>
              )}
            </div>

            <div className="admin-order-glance" aria-label="Tóm tắt tài chính đơn hàng">
              <article><span>Tổng đơn</span><strong>{formatCurrency(order.total_amount)}</strong><small>{order.items?.length || 0} sản phẩm</small></article>
              <article><span>Đã thu</span><strong>{formatCurrency(order.paid_amount)}</strong><small>{getOrderPaymentStatusLabel()}</small></article>
              <article><span>Còn phải thu</span><strong>{formatCurrency(order.remaining_amount)}</strong><small>{getPaymentMethodLabel(order.payment_method)}</small></article>
            </div>

            {order.cancel_request_status && order.cancel_request_status !== 'none' && (
              <section className={`order-detail-card admin-cancel-request-card is-${order.cancel_request_status}`}>
                <div>
                  <span className="section-eyebrow">Yêu cầu hủy đơn Handmade</span>
                  <h2>{order.cancel_request_status_label}</h2>
                  <p><strong>Lý do khách gửi:</strong> {order.cancel_request_reason || 'Chưa có'}</p>
                  <p><strong>Ngày gửi:</strong> {formatDate(order.cancel_requested_at)}</p>
                  {order.cancel_request_decision_note && (
                    <p><strong>Ghi chú xử lý:</strong> {order.cancel_request_decision_note}</p>
                  )}
                </div>
                {order.cancel_request_status === 'pending' && (
                  <div className="admin-cancel-request-actions">
                    <button className="btn btn-danger-soft" type="button" onClick={() => setCancelDecision('accepted')}>
                      Chấp nhận hủy
                    </button>
                    <button className="btn btn-outline-custom" type="button" onClick={() => setCancelDecision('rejected')}>
                      Từ chối hủy
                    </button>
                  </div>
                )}
              </section>
            )}

            <div className="admin-order-detail-layout">
              <main className="admin-order-primary-column">
                <section className="order-detail-card admin-order-products-card">
                  <div className="admin-order-section-title">
                    <div><h2>Sản phẩm trong đơn</h2></div>
                    <small>{order.items?.length || 0} mặt hàng</small>
                  </div>
                  {(order.items || []).map((item) => (
                    <article className="order-item-row" key={item.id}>
                      <div className="order-item-image">
                        {item.image_url ? <img src={getImageSrc(item.image_url)} alt={item.product_name} /> : <span>LN</span>}
                      </div>
                      <div className="admin-order-item-copy">
                        <strong>{item.product_name}</strong>
                        <span>{order.custom_request_id ? 'Sản phẩm handmade theo yêu cầu' : item.product_id ? `Mã sản phẩm #${item.product_id}` : 'Sản phẩm' } · Số lượng {item.quantity}</span>
                        <small>{formatCurrency(item.price)} / sản phẩm</small>
                      </div>
                      <strong className="admin-order-item-price">{formatCurrency(item.subtotal)}</strong>
                    </article>
                  ))}
                </section>

                <section className="order-detail-card payment-section admin-order-payment-card">
                  <div className="admin-order-section-title">
                    <div><h2>Chi tiết thanh toán</h2></div>
                    <span className={`admin-order-payment-status is-${order.payment_status || 'unpaid'}`}>{getOrderPaymentStatusLabel()}</span>
                  </div>

                  <div className="admin-order-payment-summary">
                    <div className="admin-order-money-lines">
                      <p><span>Tiền hàng</span><strong>{formatCurrency(order.subtotal)}</strong></p>
                      <p><span>Phí vận chuyển</span><strong>{formatCurrency(order.shipping_fee)}</strong></p>
                      {Number(order.discount_amount) > 0 && <p><span>Giảm giá{order.voucher_code ? ` · ${order.voucher_code}` : ''}</span><strong>−{formatCurrency(order.discount_amount)}</strong></p>}
                      {Number(order.shipping_discount_amount) > 0 && <p><span>Giảm phí vận chuyển</span><strong>−{formatCurrency(order.shipping_discount_amount)}</strong></p>}
                      <p className="is-total"><span>Tổng thanh toán</span><strong>{formatCurrency(order.total_amount)}</strong></p>
                      {order.deposit_required && <p className="is-deposit"><span>Đặt cọc dự kiến · 50% tiền hàng</span><strong>{formatCurrency(order.deposit_amount)}</strong></p>}
                    </div>
                    <div className="admin-order-due-card">
                      <span>{handmadeBalanceUsesCod ? 'Tiền COD cần thu hộ' : 'Số tiền còn phải thu'}</span>
                      <strong>{formatCurrency(order.remaining_amount)}</strong>
                      <small>{order.payment_blocked_reason || `Phương thức phần còn lại: ${getPaymentMethodLabel(pendingHandmadeBalance?.payment_method || order.payment_method)}`}</small>
                    </div>
                  </div>

                  {order.deposit_required && (
                    <div className="admin-payment-progress">
                      <div>
                        <span>Đặt cọc</span>
                        <strong>{formatCurrency(order.deposit_amount)}</strong>
                        <em className={order.deposit_paid ? 'done' : 'pending'}>{order.deposit_paid ? 'Đã thanh toán' : 'Chờ xác nhận'}</em>
                      </div>
                      <div>
                        <span>Phần còn lại</span>
                        <strong>{formatCurrency(order.remaining_amount)}</strong>
                        <em className={order.payment_status === 'paid' ? 'done' : 'pending'}>{order.payment_status === 'paid' ? 'Đã thanh toán' : 'Chưa thu đủ'}</em>
                        {pendingHandmadeBalance && <small>Phương thức: {getPaymentMethodLabel(pendingHandmadeBalance.payment_method)}</small>}
                      </div>
                    </div>
                  )}

                  <div className="admin-order-payment-meta">
                    <span>Phương thức<strong>{getPaymentMethodLabel(order.payment_method)}</strong></span>
                    <span>Trạng thái thanh toán<strong>{getOrderPaymentStatusLabel()}</strong></span>
                    <span>Đã ghi nhận<strong>{formatCurrency(order.paid_amount)}</strong></span>
                    {order.payment?.created_at && <span>Ngày tạo giao dịch<strong>{formatDate(order.payment.created_at)}</strong></span>}
                  </div>

                  {order.payments?.length > 0 ? (
                    <div className="admin-payment-history">
                      <h3>Lịch sử thanh toán</h3>
                      {order.payments.map((payment) => (
                        <p key={payment.id}>
                          <span>{payment.payment_stage === 'deposit' ? 'Đặt cọc' : payment.payment_stage === 'balance' ? 'Thanh toán phần còn lại' : payment.payment_stage === 'full' ? 'Thanh toán đơn hàng' : 'Khoản thanh toán'} · {getPaymentMethodLabel(payment.payment_method)} — {payment.status_label}</span>
                          <strong>{formatCurrency(payment.amount)}</strong>
                          <small>{formatDate(payment.paid_at || payment.created_at)}</small>
                        </p>
                      ))}
                    </div>
                  ) : <p className="admin-order-empty-state">Chưa có khoản thanh toán nào được ghi nhận.</p>}

                  {isBankTransferOrder && (
                    <div className="admin-transfer-confirmation-heading">
                      <h3>Thông tin giao dịch</h3>
                    </div>
                  )}
                  {!order.custom_request_id && order.payment_method === 'bank_transfer' && order.transfer_report?.report && (
                    <div className={`admin-transfer-report-status is-${order.transfer_report.report.status}`} role="status">
                      <div><strong>{sepayReconciledReport ? 'Đã đối soát tự động qua SePay' : order.transfer_report.report.status === 'reported' ? 'Khách đã báo chuyển khoản' : order.transfer_report.report.status === 'not_received' ? 'Chưa nhận được tiền' : order.transfer_report.report.review_note?.startsWith('MANUAL_TRANSFER_SIMULATION:') ? 'Đã xác nhận' : 'Đã xác nhận nhận tiền'}</strong>
                        {order.transfer_report.report.review_note?.startsWith('MANUAL_TRANSFER_SIMULATION:') ? (
                          <>
                            <small className="admin-transfer-simulation-meta"><span>Số tiền</span><strong>{formatCurrency(order.transfer_report.report.amount_snapshot)}</strong><span>Xác nhận lúc</span><strong>{formatDate(order.transfer_report.report.reviewed_at)}</strong></small>
                          </>
                        ) : (
                          <small>Báo lúc {formatDate(order.transfer_report.report.reported_at)} · {formatCurrency(order.transfer_report.report.amount_snapshot)}</small>
                        )}</div>
                      {order.transfer_report.report.status === 'reported' && !sepayReconciledReport && (
                        <button className="btn btn-outline-custom" type="button" onClick={markTransferNotReceived} disabled={isConfirmingPayment}>
                          Chưa nhận được tiền
                        </button>
                      )}
                    </div>
                  )}

                  {isBankTransferOrder && order.sepay_events?.available && sepayEvents.length > 0 && (
                    <div className="admin-sepay-event-list" aria-label="Thông tin giao dịch SePay">
                      {sepayEvents.map((event) => (
                        <article className="admin-sepay-event" key={event.id}>
                          <div>
                            <strong>{event.processing_status === 'matched' ? 'Xác nhận tự động' : event.processing_status === 'needs_review' ? 'Cần đối soát' : event.processing_status === 'ignored' ? 'Đã bỏ qua' : 'Đang xử lý'}</strong>
                            <small>{event.payment_stage_snapshot === 'deposit' ? 'Thanh toán đặt cọc' : event.payment_stage_snapshot === 'balance' ? 'Thanh toán phần còn lại' : event.payment_stage_snapshot === 'full' ? 'Thanh toán đơn hàng' : 'Chưa xác định giai đoạn'}{event.payment_code ? ` · Nội dung chuyển khoản: ${event.payment_code}` : ''}</small>
                            {event.provider === 'sepay' && <small className="admin-sepay-source">Đối soát qua SePay</small>}
                          </div>
                          <dl>
                            <div><dt>Mã giao dịch</dt><dd>{event.transaction_id}</dd></div>
                            <div><dt>Số tiền</dt><dd>{formatCurrency(event.transfer_amount)}</dd></div>
                            <div><dt>Thời điểm</dt><dd>{formatDate(event.processed_at || event.received_at)}</dd></div>
                          </dl>
                        </article>
                      ))}
                    </div>
                  )}

                  {(order.ordinary_transfer ? order.ordinary_transfer.blocked_reason : order.payment_blocked_reason) && <p className="alert alert-warning">{order.ordinary_transfer ? order.ordinary_transfer.blocked_reason : order.payment_blocked_reason}</p>}
                  {order.ordinary_transfer?.can_confirm && <p className="admin-order-reconcile-hint">Chỉ xác nhận khi đã kiểm tra tiền thực nhận.</p>}
                  {(order.ordinary_transfer?.can_confirm || (order.next_payment_stage && !order.payment_blocked_reason
                    && (!(order.payment_method === 'cod' || handmadeBalanceUsesCod) || order.order_status === 'shipping'))) && (
                    <button className="btn btn-primary-custom admin-order-confirm-payment" type="button" onClick={openPaymentConfirm} disabled={isConfirmingPayment}>
                      {isConfirmingPayment ? 'Đang xác nhận...' : getConfirmPaymentText()}
                    </button>
                  )}
                  {(order.payment_method === 'cod' || handmadeBalanceUsesCod) && order.payment_status !== 'paid' && order.order_status === 'shipping' && (
                    <p className="admin-order-reconcile-hint">Chỉ xác nhận khi cửa hàng đã thực nhận tiền từ khách.</p>
                  )}
                  {(order.payment_method === 'cod' || handmadeBalanceUsesCod) && order.payment_status !== 'paid' && order.order_status === 'delivered' && (
                    <p className="admin-order-reconcile-hint">Đơn đã giao nhưng chưa ghi nhận tiền COD. Cần đối soát riêng; không thể xác nhận thu tiền tại trạng thái này.</p>
                  )}
                  {(order.payment_method === 'cod' || handmadeBalanceUsesCod) && order.payment_status !== 'paid'
                    && !['shipping', 'delivered', 'cancelled'].includes(order.order_status) && (
                    <p className="admin-order-reconcile-hint">Chỉ xác nhận đã thu tiền COD khi đơn đang ở trạng thái đang giao.</p>
                  )}
                  {!order.payment_method && <p className="payment-muted">Khách hàng chưa chọn phương thức thanh toán.</p>}
                </section>

                <section className="order-detail-card admin-order-history-card">
                  <div className="admin-order-section-title"><div><h2>Lịch sử xử lý</h2></div></div>
                  <div className="admin-order-timeline">
                    <div><i className="is-done"/><span><strong>Đơn hàng được tạo</strong><small>{formatDate(order.created_at)}</small></span></div>
                    <div><i className="is-current"/><span><strong>Trạng thái hiện tại · {order.order_status_label || order.order_status}</strong><small>Cập nhật lần cuối: {formatDate(order.updated_at)}</small></span></div>
                  </div>
                </section>
              </main>

              <aside className="admin-order-secondary-column">
                <section className="order-detail-card admin-order-customer-card">
                  <div className="admin-order-section-title"><div><h2>Thông tin liên hệ</h2></div></div>
                  <div className="admin-order-person"><span>{(order.customer_name || order.receiver_name || 'K').trim().charAt(0).toUpperCase()}</span><strong>{order.customer_name || 'Chưa có tên khách hàng'}</strong></div>
                  <p><small>Số điện thoại</small><strong>{order.receiver_phone || 'Chưa có'}</strong></p>
                  <p><small>Email</small><strong>{order.customer_email || 'Chưa có'}</strong></p>
                </section>

                <section className="order-detail-card admin-order-shipping-card">
                  <div className="admin-order-section-title"><div><h2>Địa chỉ nhận hàng</h2></div></div>
                  <p>{order.shipping_address || 'Chưa có địa chỉ nhận hàng.'}</p>
                  {order.shipping_latitude != null && order.shipping_latitude !== ''
                    && order.shipping_longitude != null && order.shipping_longitude !== ''
                    && Number.isFinite(Number(order.shipping_latitude)) && Number.isFinite(Number(order.shipping_longitude))
                    && Number(order.shipping_latitude) >= -90 && Number(order.shipping_latitude) <= 90
                    && Number(order.shipping_longitude) >= -180 && Number(order.shipping_longitude) <= 180 && (
                    <div className="admin-order-delivery-location">
                      <button type="button" className="btn btn-outline-custom" onClick={() => setShowDeliveryLocation((shown) => !shown)}>
                        {showDeliveryLocation ? 'Ẩn vị trí giao hàng' : 'Xem vị trí giao hàng'}
                      </button>
                      {showDeliveryLocation && <Suspense fallback={<p role="status">Đang tải bản đồ…</p>}>
                        <OrderDeliveryMap latitude={Number(order.shipping_latitude)} longitude={Number(order.shipping_longitude)} />
                      </Suspense>}
                    </div>
                  )}
                  {order.note && <div className="admin-order-note"><small>Ghi chú đơn hàng</small><p>{order.note}</p></div>}
                </section>

                <section className="order-detail-card admin-order-actions-card">
                  <div className="admin-order-section-title"><div><h2>Xử lý đơn hàng</h2></div></div>
                  <div className="admin-order-status-readout"><small>Trạng thái đơn hàng</small><strong>{getOrderStatusLabel(order.order_status)}</strong></div>
                  <div className="admin-order-status-readout is-payment"><small>Trạng thái thanh toán</small><strong>{getOrderPaymentStatusLabel()}</strong></div>
                  {(() => {
                    const action = getOrderNextAction(order)
                    if (!action) return <small className="admin-order-status-help">Đơn này không còn bước xử lý tiếp theo.</small>
                    return <div className="admin-handmade-order-action">
                      {action.helper && <small className="admin-order-status-help">{action.helper}</small>}
                      <button className="btn btn-primary-custom w-100" type="button" disabled={isUpdatingStatus || action.disabled}
                        onClick={() => updateStatus(action.nextStatus)}>
                        {isUpdatingStatus ? 'Đang cập nhật…' : action.label}
                      </button>
                    </div>
                  })()}
                </section>
              </aside>
            </div>

            <ConfirmDialog
              open={Boolean(paymentConfirm)}
              title={paymentConfirm?.title}
              message={paymentConfirm?.message}
              confirmLabel="Xác nhận đã nhận tiền"
              isLoading={isConfirmingPayment}
              onCancel={() => { if (!isConfirmingPayment) setPaymentConfirm(null) }}
              onConfirm={confirmPayment}
            />

            <ConfirmDialog
              open={Boolean(cancelDecision)}
              title={cancelDecision === 'accepted' ? 'Chấp nhận hủy đơn?' : 'Từ chối yêu cầu hủy?'}
              message={cancelDecision === 'accepted'
                ? 'Đơn sẽ chuyển sang Đã hủy. Lịch sử thanh toán cọc vẫn được giữ nguyên để đối soát.'
                : 'Đơn sẽ giữ trạng thái hiện tại và khách sẽ thấy phản hồi của admin.'}
              confirmLabel={cancelDecision === 'accepted' ? 'Chấp nhận hủy' : 'Từ chối hủy'}
              tone={cancelDecision === 'accepted' ? 'danger' : 'primary'}
              isLoading={isResolvingCancel}
              reasonLabel="Ghi chú xử lý *"
              reasonPlaceholder={cancelDecision === 'accepted' ? 'Ví dụ: Shop đã xác nhận yêu cầu hủy, tiền cọc xử lý theo chính sách.' : 'Ví dụ: Sản phẩm đã hoàn thiện nên shop chưa thể hủy đơn.'}
              reasonValue={cancelDecisionReason}
              reasonRequired
              onReasonChange={setCancelDecisionReason}
              onCancel={() => {
                setCancelDecision(null)
                setCancelDecisionReason('')
              }}
              onConfirm={resolveCancelRequest}
            />
          </>
        )}
    </section>
  )
}

export default AdminOrderDetail
