import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../services/api'
import './Offers.css'

const money = (value) => `${Number(value || 0).toLocaleString('vi-VN')}đ`
const formatDiscount = (voucher) => voucher.discount_type === 'percent'
  ? `Giảm ${Number(voucher.discount_value)}%${voucher.max_discount_amount ? ` · tối đa ${money(voucher.max_discount_amount)}` : ''}`
  : `Giảm ${money(voucher.discount_value)}`
const formatDate = (value) => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Đang cập nhật' : date.toLocaleDateString('vi-VN')
}

async function copyText(value) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value)
  const input = document.createElement('textarea')
  input.value = value
  input.setAttribute('readonly', '')
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.appendChild(input)
  input.select()
  const copied = document.execCommand('copy')
  input.remove()
  if (!copied) throw new Error('copy_failed')
}

function Offers() {
  const [vouchers, setVouchers] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copiedCode, setCopiedCode] = useState('')
  const [copyError, setCopyError] = useState('')

  useEffect(() => {
    let active = true
    api.get('/vouchers/public', { params: { limit: 100 } })
      .then((response) => {
        if (active) setVouchers(Array.isArray(response.data?.data) ? response.data.data : [])
      })
      .catch((requestError) => {
        if (active) setError(requestError.response?.data?.message || 'Chưa thể tải ưu đãi lúc này. Vui lòng thử lại sau.')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const handleCopy = async (code) => {
    setCopiedCode('')
    setCopyError('')
    try {
      await copyText(code)
      setCopiedCode(code)
    } catch {
      setCopyError('Không thể sao chép mã. Bạn có thể chọn và sao chép thủ công.')
    }
  }

  return (
    <main className="public-offers-page">
      <div className="public-offers-shell">
        <nav className="public-offers-breadcrumb" aria-label="Đường dẫn">
          <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span><span>Ưu đãi</span>
        </nav>

        <header className="public-offers-heading">
          <span className="public-offers-eyebrow">LEN NHÀ MÌNH · ƯU ĐÃI</span>
          <h1>Ưu đãi dành cho bạn</h1>
          <p>Mã giảm giá đang áp dụng cho các sản phẩm handmade có sẵn.</p>
        </header>

        {loading ? <div className="public-offers-state" role="status">Đang tải ưu đãi…</div>
          : error ? <div className="public-offers-state is-error" role="alert">{error}</div>
            : vouchers.length === 0 ? <div className="public-offers-state">
              <strong>Chưa có ưu đãi công khai</strong>
              <span>Len Nhà Mình sẽ cập nhật mã mới tại đây khi có chương trình phù hợp.</span>
              <Link to="/products">Khám phá sản phẩm</Link>
            </div>
              : <div className="public-offers-grid">
                {vouchers.map((voucher) => (
                  <article className="public-offer-card" key={voucher.code}>
                    <div className="public-offer-card__top">
                      <span className="public-offer-card__tag">ƯU ĐÃI</span>
                      <strong>{formatDiscount(voucher)}</strong>
                    </div>
                    <div className="public-offer-card__body">
                      <div className="public-offer-card__code-row">
                        <code>{voucher.code}</code>
                        <button type="button" onClick={() => handleCopy(voucher.code)}>
                          {copiedCode === voucher.code ? 'Đã sao chép' : 'Sao chép mã'}
                        </button>
                      </div>
                      <p>Đơn hàng tối thiểu <strong>{money(voucher.min_order_amount)}</strong></p>
                      <p>Hết hạn <strong>{formatDate(voucher.expires_at)}</strong></p>
                      <Link className="public-offer-card__use" to="/products">Dùng ngay <span aria-hidden="true">→</span></Link>
                    </div>
                  </article>
                ))}
              </div>}
        {copyError && <p className="public-offers-copy-error" role="alert">{copyError}</p>}
        <p className="public-offers-note">Ưu đãi chỉ áp dụng cho sản phẩm bán sẵn. Mã sẽ được kiểm tra lại tại Checkout.</p>
      </div>
    </main>
  )
}

export default Offers
