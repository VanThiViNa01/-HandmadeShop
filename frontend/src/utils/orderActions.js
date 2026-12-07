// UI mirrors backend rules. The backend remains the authority for every write.
export function canReviewOrder(order) {
  return order?.order_status === 'completed' && order?.payment_fully_paid === true
}

export const handmadeOrderTimelineSteps = [
  { key: 'pending', label: 'Chờ xác nhận đơn' },
  { key: 'confirmed', label: 'Chờ thực hiện' },
  { key: 'processing', label: 'Đang làm sản phẩm handmade' },
  { key: 'ready', label: 'Sản phẩm đã hoàn thiện' },
  { key: 'shipping', label: 'Đang giao hàng' },
  { key: 'delivered', label: 'Đã giao hàng' },
  { key: 'completed', label: 'Hoàn thành đơn hàng' },
]

export const ordinaryOrderTimelineSteps = [
  { key: 'pending', label: 'Chờ xác nhận' },
  { key: 'confirmed', label: 'Chờ lấy hàng' },
  { key: 'shipping', label: 'Đang giao hàng' },
  { key: 'delivered', label: 'Đã giao' },
  { key: 'completed', label: 'Hoàn thành' },
]

const handmadeNextActions = {
  pending: { nextStatus: 'confirmed', label: 'Xác nhận đơn cũ' },
  confirmed: { nextStatus: 'processing', label: 'Bắt đầu sản xuất' },
  processing: { nextStatus: 'ready', label: 'Xác nhận hoàn thiện sản phẩm' },
  ready: { nextStatus: 'shipping', label: 'Bàn giao vận chuyển' },
  shipping: { nextStatus: 'delivered', label: 'Xác nhận giao thành công' },
  delivered: { nextStatus: 'completed', label: 'Hoàn thành đơn hàng', requiresFullPayment: true },
}

const ordinaryNextActions = {
  confirmed: { nextStatus: 'shipping', label: 'Bàn giao vận chuyển' },
  processing: { nextStatus: 'ready', label: 'Xác nhận đã chuẩn bị xong' },
  ready: { nextStatus: 'shipping', label: 'Bàn giao vận chuyển' },
  shipping: { nextStatus: 'delivered', label: 'Xác nhận giao thành công' },
  delivered: { nextStatus: 'completed', label: 'Hoàn thành đơn hàng', requiresFullPayment: true },
}

export function getHandmadeOrderNextAction(order) {
  if (!order?.custom_request_id || ['cancelled', 'canceled', 'completed'].includes(order.order_status)) return null
  const action = handmadeNextActions[order.order_status]
  if (!action) return null
  if (action.requiresFullPayment && order.payment_fully_paid !== true) {
    const needsReconciliation = order.payment_status === 'paid'
    return {
      ...action,
      disabled: true,
      label: needsReconciliation ? 'Kiểm tra thanh toán trong chi tiết' : 'Chờ thanh toán đủ',
      helper: needsReconciliation
        ? 'Cờ thanh toán đã báo đủ; cần mở chi tiết để kiểm tra các khoản thu đã xác nhận trước khi hoàn thành.'
        : 'Admin xác nhận đủ các khoản thu trước khi hoàn thành đơn.',
    }
  }
  return { ...action, disabled: false }
}

export function getOrderNextAction(order) {
  if (!order || ['cancelled', 'canceled', 'completed'].includes(order.order_status)) return null
  if (order.custom_request_id) return getHandmadeOrderNextAction(order)
  if (order.order_status === 'pending') {
    if (order.payment_method === 'cod') return { nextStatus: 'confirmed', label: 'Xác nhận đơn', disabled: false }
    if (order.payment_method === 'bank_transfer' && order.payment_status === 'paid') {
      if (order.payment_fully_paid !== true) {
        return { nextStatus: 'confirmed', label: 'Kiểm tra thanh toán trong chi tiết', disabled: true,
          helper: 'Cờ thanh toán đã báo đủ; hãy đối soát các khoản đã xác nhận trong chi tiết đơn.' }
      }
      return { nextStatus: 'confirmed', label: 'Chuyển sang chờ lấy hàng', disabled: false }
    }
    if (order.payment_method === 'bank_transfer') {
      return {
        nextStatus: 'confirmed',
        label: 'Chờ khách thanh toán',
        disabled: true,
        helper: 'Đơn chỉ chuyển sang chờ lấy hàng sau khi admin xác nhận đã nhận đủ tiền.',
      }
    }
    return null
  }
  const action = ordinaryNextActions[order.order_status]
  if (!action) return null
  if (order.payment_method === 'bank_transfer' && order.payment_fully_paid !== true) {
    return {
      ...action,
      disabled: true,
      label: order.payment_status === 'paid' ? 'Kiểm tra thanh toán trong chi tiết' : 'Chờ thanh toán đủ',
      helper: 'Đơn chuyển khoản chỉ được xử lý tiếp sau khi backend xác minh khoản tiền đã được admin xác nhận đủ.',
    }
  }
  if (action.requiresFullPayment && order.payment_fully_paid !== true) {
    return {
      ...action,
      disabled: true,
      label: order.payment_method === 'cod' ? 'Chờ xác nhận thu COD' : order.payment_status === 'paid' ? 'Kiểm tra thanh toán trong chi tiết' : 'Chờ thanh toán đủ',
      helper: 'Chỉ hoàn thành sau khi đã giao hàng và backend xác minh các khoản thanh toán admin xác nhận đã thu đủ.',
    }
  }
  return { ...action, disabled: false }
}

export function getHandmadeOrderProgress(order) {
  if (!order?.custom_request_id) return null
  if (['cancelled', 'canceled'].includes(order.order_status)) {
    return { cancelled: true, currentIndex: -1, steps: [] }
  }
  const currentIndex = handmadeOrderTimelineSteps.findIndex((step) => step.key === order.order_status)
  return {
    cancelled: false,
    currentIndex,
    steps: handmadeOrderTimelineSteps.map((step, index) => ({
      ...step,
      isDone: currentIndex >= 0 && index < currentIndex,
      isCurrent: index === currentIndex,
      stateLabel: currentIndex < 0 ? 'Chưa xác định' : index < currentIndex ? 'Đã qua' : index === currentIndex ? 'Hiện tại' : 'Chưa đến',
    })),
  }
}

export function getOrdinaryOrderProgress(order) {
  if (!order || order.custom_request_id) return null
  if (['cancelled', 'canceled'].includes(order.order_status)) return { cancelled: true, currentIndex: -1, steps: [] }
  const currentIndex = order.order_status === 'completed' ? 4
    : order.order_status === 'delivered' ? 3
      : ['shipping', 'delivering'].includes(order.order_status) ? 2
        : ['confirmed', 'processing', 'ready', 'preparing'].includes(order.order_status) ? 1 : 0
  return {
    cancelled: false,
    currentIndex,
    steps: ordinaryOrderTimelineSteps.map((step, index) => {
      const isDone = index < currentIndex
      const isCurrent = index === currentIndex
      const label = step.key === 'pending' && order.order_status === 'pending'
        && order.payment_method === 'bank_transfer' && order.payment_status !== 'paid'
        ? 'Chờ thanh toán'
        : step.label
      return { ...step, label, isDone, isCurrent,
        stateLabel: isDone ? 'Đã hoàn tất' : isCurrent ? 'Đang ở bước này' : 'Chưa đến bước này' }
    }),
  }
}

export function getOrderActions(order) {
  if (!order) return { canDirectCancel: false, canRequestCancel: false, canSelectPayment: false, paymentMethods: [], cancellationReason: '', paymentReason: '' }
  const handmade = Boolean(order.custom_request_id || order.deposit_required)
  const receipts = order.payments || []
  const hasPaidReceipt = receipts.some((payment) => payment.status === 'paid')
  const paidFlag = ['paid', 'deposit_paid'].includes(order.payment_status)
  const pendingCancel = order.cancel_request_status === 'pending'
  const active = ['pending', 'confirmed', 'processing', 'ready', 'shipping'].includes(order.order_status)
  const cancelled = order.order_status === 'cancelled'
  const canDirectCancel = order.order_status === 'pending' && !hasPaidReceipt && !paidFlag && !pendingCancel
  const canRequestCancel = handmade && hasPaidReceipt && active && !pendingCancel
  let cancellationReason = ''
  if (!canDirectCancel && !canRequestCancel) {
    if (cancelled) cancellationReason = 'Đơn đã hủy.'
    else if (!active) cancellationReason = 'Không thể hủy đơn đã giao, đã hoàn thành hoặc có trạng thái không hỗ trợ.'
    else if (pendingCancel) cancellationReason = 'Yêu cầu hủy đang chờ admin xử lý.'
    else if (hasPaidReceipt || paidFlag) cancellationReason = 'Đơn đã có thanh toán hoặc cần đối soát. Vui lòng liên hệ shop để xử lý an toàn.'
    else cancellationReason = 'Chỉ được hủy trực tiếp khi đơn còn chờ xác nhận và chưa nhận tiền. Vui lòng liên hệ shop.'
  }
  let paymentReason = ''
  if (cancelled) paymentReason = 'Đơn đã hủy, không thể chọn phương thức hoặc thanh toán thêm.'
  else if (!handmade && order.payment_method === 'bank_transfer' && order.ordinary_transfer?.mode === 'legacy') {
    paymentReason = order.ordinary_transfer.blocked_reason || (order.ordinary_transfer.paid ? 'Admin đã xác nhận nhận đủ tiền chuyển khoản.' : 'Đơn chuyển khoản chưa ghi nhận tiền; chỉ admin xác nhận sau khi thực nhận.')
  }
  else if (!order.payment_schema_ready && !handmade && order.payment_method === 'cod' && order.payment_status === 'unpaid'
    && receipts.length === 1 && receipts[0].payment_method === 'cod' && receipts[0].status === 'unpaid' && !receipts[0].paid_at
    && Number(receipts[0].amount) === Number(order.total_amount)) {
    paymentReason = 'Đơn COD chưa thu tiền; bạn thanh toán khi nhận hàng. Chức năng admin xác nhận thực nhận tiền hiện chưa khả dụng với cấu trúc database này.'
  }
  else if (!order.payment_schema_ready) paymentReason = 'Thanh toán đang tạm khóa: cấu trúc database chưa tương thích.'
  else if (!order.payment_method && (receipts.length || paidFlag)) paymentReason = 'Đơn có dữ liệu thanh toán cần đối soát; không thể tạo khoản mới.'
  else if (order.payment_method) paymentReason = order.payment_blocked_reason || ''
  const canChangeHandmadeBalance = handmade && order.payment_schema_ready
    && order.next_payment_stage === 'balance' && order.can_change_payment_method === true
    && !paymentReason
  return { canDirectCancel, canRequestCancel, cancellationReason, paymentReason,
    canSelectPayment: (!order.payment_method && !paymentReason) || canChangeHandmadeBalance,
    paymentMethods: handmade
      ? (order.next_payment_stage === 'balance' ? ['bank_transfer', 'cod'] : ['bank_transfer'])
      : ['cod', 'bank_transfer'] }
}
