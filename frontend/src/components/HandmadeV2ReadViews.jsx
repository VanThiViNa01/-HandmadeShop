// Presentation only: no authentication, network access or workflow mutations.
export function HandmadeV2Progress({ progress, demo = false }) {
  if (!progress || progress.requiresReview || progress.steps?.length !== 8) {
    return <p role="status">Chưa có tiến trình đáng tin cậy từ backend.</p>
  }
  if (!demo) {
    const groups = [[0], [1,2], [3], [4,5,6,7]]
    const names = ['Gửi yêu cầu', 'Mẫu thiết kế và báo giá', 'Xác nhận hoặc chỉnh sửa', 'Đặt hàng, thanh toán và giao hàng']
    const current = groups.findIndex(indices => indices.includes(progress.currentStep - 1))
    return <section className="request-timeline-card"><h2>Tiến trình đặt riêng</h2><ol className="request-timeline">{groups.map((indices,i)=><li key={names[i]} className={'request-timeline-step '+(indices.every(n=>progress.steps[n].status==='completed')?'done':i===current?'current':'waiting')} aria-current={i===current?'step':undefined}><span>{i+1}</span><strong>{names[i]}</strong><small>{indices.some(n=>['rejected','cancelled'].includes(progress.steps[n].status))?'Cần xem phản hồi':indices.every(n=>progress.steps[n].status==='completed')?'Hoàn thành':i===current?'Đang xử lý':'Chưa bắt đầu'}</small></li>)}</ol></section>
  }
  const labels = { completed: 'Hoàn thành', processing: 'Đang xử lý', rejected: 'Bị từ chối', cancelled: 'Đã hủy' }
  return <section className={demo ? 'demo-panel' : 'request-timeline-card'}>
    <h2>Tiến trình Handmade</h2>
    <ol className={demo ? 'demo-progress' : 'request-timeline handmade-v2-progress'}>
      {progress.steps.map(step => <li key={step.number}
        className={demo ? step.status + (step.number === progress.currentStep ? ' current' : '') : `request-timeline-step ${step.status === 'completed' ? 'done' : step.number === progress.currentStep ? 'current' : 'waiting'}`}
        aria-current={step.number === progress.currentStep ? 'step' : undefined}>
        {demo ? <b>{step.status === 'completed' ? '✓' : step.number}</b> : <span>{step.status === 'completed' ? '✓' : step.number}</span>}<strong>{step.label}</strong>
        <small>{labels[step.status] || (step.blocked ? 'Đang khóa' : step.number === progress.currentStep ? 'Đang chờ' : 'Chưa bắt đầu')}</small>
      </li>)}
    </ol>
  </section>
}

export function HandmadeV2Samples({ detail, demo = false, renderAction }) {
  if (!detail.options?.length) return null
  return <section className={demo ? 'demo-panel' : 'order-detail-card'}>
    <h2>Phương án thiết kế{demo && <span className="demo-chip">DEMO · Không phải AI thật</span>}</h2>
    <div className={demo ? 'demo-samples' : 'request-gallery'}>{detail.options.map(option => <article key={option.id}
      className={demo ? 'demo-sample ' + (option.id === detail.selectedOptionId ? 'selected' : '') : 'handmade-v2-sample'}>
      <img src={option.imageUrl} alt={option.title + (demo ? ' — hình minh họa DEMO' : '')} width="600" height="450" />
      <div><h3>{option.title}</h3><p>{option.description}</p><p>{option.id === detail.selectedOptionId ? '✓ Khách đã chọn mẫu này' : 'Phương án tham khảo'}</p>
        {renderAction?.(option)}
      </div>
    </article>)}</div>
  </section>
}

const money = value => {
  const text = typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? String(value) : ''
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return '—'
  const [whole, fraction = ''] = text.split('.')
  return BigInt(whole).toLocaleString('vi-VN') + ',' + fraction.padEnd(2, '0') + ' đ'
}

export function HandmadeV2Quotation({ quotation: q, demo = false, children }) {
  if (!q) return null
  return <section className={demo ? 'demo-panel' : 'quotation-card'}>
    <span className={demo ? 'demo-eyebrow' : 'section-eyebrow'}>BÁO GIÁ CHÍNH THỨC · PHIÊN BẢN {q.version}</span>
    <h2>{q.status === 'accepted' ? 'Báo giá đã được đồng ý' : q.status === 'rejected' ? 'Báo giá đã được từ chối' : 'Báo giá từ shop'}</h2>
    <dl className={demo ? 'demo-prices' : 'quotation-breakdown'}>{[
      ['Giá gốc mỗi sản phẩm', money(q.baseUnitPrice)], ['Phụ phí mỗi sản phẩm', money(q.additionalUnitCost)],
      ['Đơn giá gộp', money(q.unitPrice)], ['Số lượng', q.quantity], ['Tiền hàng', money(q.subtotal)],
      ['Phí vận chuyển', money(q.shippingFee)], ['Tổng tiền', money(q.total)],
    ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {q.additionalCostNote && <p>Phụ phí: {q.additionalCostNote}</p>}
    <p>Thời gian thực hiện dự kiến: {q.completionDays} ngày.</p>{q.note && <p>{q.note}</p>}
    <p>Hiệu lực: {q.expiresAt ? new Date(q.expiresAt).toLocaleString('vi-VN') + ' (giờ máy)' : 'Không đặt thời hạn'}{q.expired && ' — ĐÃ HẾT HẠN'}</p>
    {q.decidedAt && <p>Ngày phản hồi: {new Date(q.decidedAt).toLocaleString('vi-VN')}</p>}
    {q.rejectionReason && <p>Lý do từ chối: {q.rejectionReason}</p>}
    <p>Đồng ý báo giá chưa phải bằng chứng đã tạo đơn hàng hoặc đã nhận tiền.</p>
    {children}
  </section>
}

const paymentStatusLabels = {
  unpaid: 'Chưa thanh toán',
  pending: 'Đang chờ xác nhận thanh toán',
  deposit_paid: 'Đã thanh toán cọc',
  paid: 'Đã thanh toán đủ',
}

export function HandmadeV2Order({ order, adminView = false }) {
  if (!order) return null
  const paymentStatus = paymentStatusLabels[order.paymentStatus] || 'Chưa xác minh trạng thái thanh toán'
  const collected = order.collected !== null && order.collected !== undefined ? money(order.collected) : 'Chưa được API cung cấp'
  const remainingValue = order.remaining ?? order.remainingAmount ?? order.remaining_amount
  const remaining = remainingValue !== null && remainingValue !== undefined ? money(remainingValue) : null
  const orderPath = `${adminView ? '/admin/orders/' : '/orders/'}${order.id}`
  return <section className="order-detail-card">
    <h3>Đơn hàng Handmade {order.orderCode}</h3>
    <p>Trạng thái đơn: {order.status === 'pending' ? 'Chờ thực hiện / chờ đặt cọc' : order.status}</p>
    <p>Trạng thái thanh toán: {paymentStatus}</p>
    <p>Mẫu #{order.sampleId} · Báo giá #{order.quoteId}</p>
    <dl className="quotation-breakdown">{[['Tiền hàng',order.subtotal],['Phí vận chuyển',order.shippingFee],['Tổng đơn',order.total],['Cọc dự kiến 50% tiền hàng',order.deposit],['Phần còn lại sau cọc theo báo giá',order.balance],['Đã ghi nhận thanh toán',collected],['Còn phải thanh toán',remaining ?? 'Chưa được API cung cấp']].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{typeof value === 'string' && value === 'Chưa được API cung cấp' ? value : money(value)}</dd></div>)}</dl>
    <p>Thông tin số tiền còn phải trả được cập nhật tại chi tiết đơn hàng.</p>
    <a className="btn btn-outline-custom" href={orderPath}>Xem chi tiết đơn hàng</a>
  </section>
}

