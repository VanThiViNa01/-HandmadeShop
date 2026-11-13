import { useEffect } from 'react'
import { STORE_CONTACT } from '../constants/storeContact'

function OrderContactDialog({ orderCode, onClose }) {
  const emailSubject = `Hỗ trợ đơn hàng ${orderCode}`
  const emailBody = `Xin chào Len Nhà Mình,\n\nTôi cần hỗ trợ về đơn hàng ${orderCode}.\n\nNội dung cần hỗ trợ:\n\nXin cảm ơn.`
  const gmailComposeUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(STORE_CONTACT.email)}&su=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div
      className="order-contact-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        aria-labelledby="order-contact-dialog-title"
        aria-modal="true"
        className="order-contact-dialog"
        role="dialog"
      >
        <button className="order-contact-dialog__close" type="button" onClick={onClose} aria-label="Đóng cửa sổ liên hệ">
          <span aria-hidden="true">×</span>
        </button>
        <span className="order-contact-dialog__icon" aria-hidden="true">♡</span>
        <p className="order-contact-dialog__eyebrow">LEN NHÀ MÌNH · HỖ TRỢ ĐƠN HÀNG</p>
        <h2 id="order-contact-dialog-title">Liên hệ Len Nhà Mình</h2>
        <p className="order-contact-dialog__order">Mã đơn hàng <strong>{orderCode}</strong></p>

        <div className="order-contact-dialog__methods">
          <a href={`tel:${STORE_CONTACT.phone.replace(/\s/g, '')}`}>
            <span className="order-contact-dialog__method-icon" aria-hidden="true">☎</span>
            <span><small>Gọi điện</small><strong>{STORE_CONTACT.phone}</strong></span>
            <span className="order-contact-dialog__arrow" aria-hidden="true">↗</span>
          </a>
          <a href={gmailComposeUrl} target="_blank" rel="noopener noreferrer">
            <span className="order-contact-dialog__method-icon" aria-hidden="true">✉</span>
            <span><small>Email</small><strong>{STORE_CONTACT.email}</strong></span>
            <span className="order-contact-dialog__arrow" aria-hidden="true">↗</span>
          </a>
        </div>
        <p className="order-contact-dialog__hint">Khi liên hệ, bạn có thể gửi kèm mã đơn để cửa hàng hỗ trợ nhanh hơn.</p>
      </section>
    </div>
  )
}

export default OrderContactDialog
