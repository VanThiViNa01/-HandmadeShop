const labels = ['Gửi yêu cầu', 'Nhận mẫu và báo giá', 'Xác nhận hoặc chỉnh sửa', 'Đặt hàng, thanh toán và giao hàng']
const designStatuses = ['accepted', 'discussing', 'designing', 'design_approved', 'revision_requested', 'quotation_adjustment_requested']
function getStep(request) {
  if (request?.activeStep >= 1 && request.activeStep <= 4) return request.activeStep
  if (request?.phase === 'confirmed' || request?.order || request?.orderId || ['converted_to_order', 'quotation_confirmed'].includes(request?.status)) return 4
  if (request?.phase === 'awaiting_confirmation' || ['waiting_design_approval', 'waiting_quotation'].includes(request?.status)) return 3
  if (request?.phase === 'awaiting_shop' || designStatuses.includes(request?.status)) return 2
  return 1
}
export default function HandmadeFourStepProgress({ request = {}, activeStep, className = '', heading = 'Tiến trình yêu cầu', steps = labels, showCheckOnCompleted = false }) {
  const current = getStep({ ...request, activeStep })
  const orderStatus = request?.order?.order_status || request?.order?.status
  const orderCompleted = ['completed', 'delivered'].includes(orderStatus)
  const closed = ['cancelled', 'rejected'].includes(request.status)
  return <section className={`request-timeline-card handmade-four-step ${className}`.trim()} aria-label="Tiến trình đặt riêng">
    <div className="request-timeline-head"><span className="section-eyebrow">Quy trình Len Nhà Mình</span><h2>{heading}</h2></div>
    {closed && <p className="alert alert-light" role="status">Yêu cầu đã {request.status === 'cancelled' ? 'được hủy' : 'bị từ chối'}; các bước tiếp theo đã dừng.</p>}
    <ol className="request-timeline">{steps.map((label, index) => { const number = index + 1; const done = number < current || (number === 4 && orderCompleted); const state = done ? 'done' : number === current && !closed ? 'current' : 'waiting'; return <li className={`request-timeline-step ${state}`} key={label} aria-current={state === 'current' ? 'step' : undefined}><span>{done && showCheckOnCompleted ? '✓' : number}</span><strong>{label}</strong><small>{state === 'done' ? 'Hoàn thành' : state === 'current' ? 'Đang xử lý' : 'Chưa bắt đầu'}</small></li> })}</ol>
  </section>
}
