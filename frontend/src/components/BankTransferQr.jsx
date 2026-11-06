import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { buildBankTransferQrPayload } from '../constants/payment'

function BankTransferQr({ amount, content, config, title = 'QR VietQR chuyển khoản' }) {
  const [qrUrl, setQrUrl] = useState('')
  const isLive = config?.mode === 'live'
  const payload = useMemo(() => buildBankTransferQrPayload({ amount, content, config }), [amount, content, config])

  useEffect(() => {
    let isMounted = true

    QRCode.toDataURL(payload, {
      errorCorrectionLevel: 'M',
      margin: 2,
      scale: 8,
      color: {
        dark: '#213b2f',
        light: '#ffffff',
      },
    })
      .then((dataUrl) => {
        if (isMounted) setQrUrl(dataUrl)
      })
      .catch(() => {
        if (isMounted) setQrUrl('')
      })

    return () => {
      isMounted = false
    }
  }, [payload])

  return (
    <div className="bank-transfer-qr-card order-detail-bank-transfer-panel">
      <div className="order-detail-bank-transfer-visual">
        <span className="order-detail-bank-transfer-kicker">Quét để chuyển khoản</span>
        <div className="bank-transfer-qr-image">
          {qrUrl ? <img src={qrUrl} alt="Mã QR thông tin chuyển khoản" /> : <span>QR</span>}
        </div>
        <span className="order-detail-bank-transfer-caption">Dùng ứng dụng ngân hàng</span>
      </div>
      <div className="bank-transfer-qr-info">
        <div className="order-detail-bank-transfer-heading">
          <span className="section-eyebrow">Thanh toán chuyển khoản</span>
          <strong>{isLive ? title : 'QR thông tin DEMO'}</strong>
        </div>
        <dl>
          <div><dt>Ngân hàng</dt><dd>{config?.bankName || 'Chưa bật QR thật'}</dd></div>
          <div><dt>Chủ tài khoản</dt><dd>{isLive ? config.accountName : 'Chỉ hiển thị khi bật QR thật'}</dd></div>
          <div><dt>STK</dt><dd>{isLive ? config.accountNumber : 'Chỉ hiển thị khi bật QR thật'}</dd></div>
          <div><dt>Số tiền</dt><dd>{Number(amount || 0).toLocaleString('vi-VN')}đ</dd></div>
          <div><dt>Nội dung</dt><dd>{content}</dd></div>
        </dl>
        <p className="order-detail-bank-transfer-notice" role="status">
          {!isLive
            ? 'Thông tin demo, không chuyển tiền thật. QR không xác nhận đã thanh toán.'
            : 'Sau khi chuyển khoản, shop sẽ kiểm tra giao dịch và xác nhận đã nhận tiền.'}
        </p>
      </div>
    </div>
  )
}

export default BankTransferQr
