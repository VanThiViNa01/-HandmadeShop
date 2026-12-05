import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { buildBankTransferQrPayload } from '../constants/payment'

function BankTransferQr({ amount, content, config, title = 'QR VietQR chuyển khoản', enableCopy = false }) {
  const [qrUrl, setQrUrl] = useState('')
  const [copyFeedback, setCopyFeedback] = useState('')
  const isLive = config?.mode === 'live'
  const payload = useMemo(() => buildBankTransferQrPayload({ amount, content, config }), [amount, content, config])

  const copyValue = async (label, value) => {
    if (!enableCopy || value === undefined || value === null || String(value).trim() === '') return
    try {
      await navigator.clipboard.writeText(String(value))
      setCopyFeedback(`Đã sao chép ${label}.`)
    } catch {
      setCopyFeedback(`Không thể sao chép ${label}. Vui lòng chọn và sao chép thủ công.`)
    }
  }

  const copyButton = (label, value) => enableCopy && value ? (
    <button className="bank-transfer-copy-button" type="button" onClick={() => copyValue(label, value)}>
      Sao chép
    </button>
  ) : null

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
          <div>
            <dt>Số tài khoản</dt>
            <dd>{isLive ? config.accountNumber : 'Chỉ hiển thị khi bật QR thật'}</dd>
            {copyButton('số tài khoản', isLive ? config.accountNumber : '')}
          </div>
          <div>
            <dt>Số tiền</dt>
            <dd>{Number(amount || 0).toLocaleString('vi-VN')}đ</dd>
            {copyButton('số tiền', Number(amount || 0))}
          </div>
          <div>
            <dt>Nội dung chuyển khoản</dt>
            <dd>{content}</dd>
            {copyButton('nội dung chuyển khoản', content)}
          </div>
        </dl>
        <p className="order-detail-bank-transfer-notice" role="status">
          {!isLive
            ? 'Thông tin demo, không chuyển tiền thật. QR không xác nhận đã thanh toán.'
            : 'Trạng thái sẽ tự cập nhật khi giao dịch được đối soát. Nếu chưa cập nhật, bạn có thể báo cửa hàng để kiểm tra thủ công.'}
        </p>
        {copyFeedback && <p className="bank-transfer-copy-feedback" role="status" aria-live="polite">{copyFeedback}</p>}
      </div>
    </div>
  )
}

export default BankTransferQr
