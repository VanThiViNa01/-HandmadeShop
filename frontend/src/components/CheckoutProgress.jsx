const steps = [
  { number: 1, label: 'Giỏ hàng' },
  { number: 2, label: 'Thông tin' },
  { number: 3, label: 'Thanh toán' },
  { number: 4, label: 'Hoàn tất' },
]

function CheckoutProgress({ currentStep = 1, compact = false }) {
  return (
    <div className={`order-tracking-steps checkout-cart-progress${compact ? ' checkout-cart-progress--compact' : ''}`} aria-label="Tiến trình đặt hàng" role="list">
      {steps.map((step) => {
        const isDone = step.number < currentStep
        const isCurrent = step.number === currentStep

        return (
          <div
            className={`order-tracking-step${isDone ? ' is-done' : ''}${isCurrent ? ' is-current' : ''}`}
            key={step.number}
            role="listitem"
            aria-current={isCurrent ? 'step' : undefined}
          >
            <b>{isDone ? '✓' : step.number}</b>
            <span>{step.label}</span>
            {!compact && <small>{isDone ? 'Đã hoàn tất' : isCurrent ? 'Đang ở bước này' : 'Chưa đến bước này'}</small>}
          </div>
        )
      })}
    </div>
  )
}

export default CheckoutProgress
