import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import './MyCustomRequests.css'

const formatDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN') : ''

const getRequestStatusClass = (status = '') => {
  const normalized = status.toLowerCase()

  if (normalized.includes('từ chối') || normalized.includes('reject')) return 'cancelled'
  if (normalized.includes('hoàn') || normalized.includes('converted')) return 'completed'
  if (normalized.includes('xác nhận') || normalized.includes('confirm')) return 'confirmed'
  if (normalized.includes('chờ') || normalized.includes('pending')) return 'pending'

  return 'processing'
}

function MyCustomRequests() {
  const navigate = useNavigate()
  const [requests, setRequests] = useState([])
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }

    api.get('/custom-requests/my')
      .then((response) => setRequests(response.data.data || []))
      .catch((requestError) => {
        setError(requestError.response?.data?.message || 'Không thể tải yêu cầu của bạn.')
      })
      .finally(() => setIsLoading(false))
  }, [navigate])

  const pendingCount = requests.filter((request) => getRequestStatusClass(request.status_label || request.status) === 'pending').length
  const completedCount = requests.filter((request) => getRequestStatusClass(request.status_label || request.status) === 'completed').length

  return (
    <section className="my-requests-page">
      <div className="container my-requests-container">
        <header className="my-requests-hero">
          <div className="my-requests-hero__copy">
            <span className="my-requests-eyebrow"><i aria-hidden="true" /> LEN NHÀ MÌNH · ĐẶT RIÊNG</span>
            <h1>Yêu cầu của tôi</h1>
            <p>Theo dõi phản hồi, mẫu thiết kế, báo giá và đơn hàng handmade của bạn.</p>
          </div>
          <Link className="my-requests-create" to="/custom-request"><span aria-hidden="true">＋</span> Tạo yêu cầu mới</Link>
        </header>

        <div className="my-requests-stats" aria-label="Tổng quan yêu cầu">
          <article><span className="my-requests-stat-icon">♡</span><div><small>Tổng yêu cầu</small><strong>{requests.length}</strong></div></article>
          <article><span className="my-requests-stat-icon my-requests-stat-icon--sage">◷</span><div><small>Đang chờ xử lý</small><strong>{pendingCount}</strong></div></article>
          <article><span className="my-requests-stat-icon my-requests-stat-icon--rose">✓</span><div><small>Đã hoàn tất</small><strong>{completedCount}</strong></div></article>
        </div>

        <div className="my-requests-list-heading">
          <div><span className="my-requests-eyebrow">Hồ sơ đặt riêng</span><h2>Yêu cầu của bạn</h2></div>
          {!isLoading && requests.length > 0 && <span className="my-requests-count">{requests.length} yêu cầu</span>}
        </div>

        {isLoading && <div className="my-requests-loading" role="status"><span className="my-requests-spinner" />Đang tải yêu cầu của bạn…</div>}
        {error && <div className="my-requests-error" role="alert"><strong>Chưa thể tải danh sách</strong><span>{error}</span></div>}

        {!isLoading && !error && requests.length > 0 && (
          <div className="my-requests-grid">
            {requests.map((request) => {
              const statusText = request.status_label || request.status || 'Đang xử lý'
              const statusClass = getRequestStatusClass(statusText)
              return (
                <article className="my-request-card" key={request.id}>
                  <div className="my-request-card__top">
                    <span className="my-request-code"><span aria-hidden="true">✳</span>{request.request_code || `YC-${request.id}`}</span>
                    <span className={`my-request-status my-request-status--${statusClass}`}>{statusText}</span>
                  </div>
                  <div className="my-request-card__body">
                    <span className="my-request-product">{request.product_type || 'Sản phẩm handmade'}</span>
                    <h3>{request.title || 'Yêu cầu đặt riêng'}</h3>
                    {request.description && <p>{request.description}</p>}
                  </div>
                  <div className="my-request-card__bottom">
                    <span className="my-request-date"><span aria-hidden="true">◷</span> Gửi ngày {formatDate(request.created_at) || '—'}</span>
                    <Link to={`/custom-requests/${request.id}`} aria-label={`Xem chi tiết ${request.request_code || 'yêu cầu'}`}>Xem chi tiết <span aria-hidden="true">→</span></Link>
                  </div>
                </article>
              )
            })}
          </div>
        )}

        {!isLoading && !error && requests.length === 0 && (
          <div className="my-requests-empty">
            <span className="my-requests-empty__icon" aria-hidden="true">♡</span>
            <span className="my-requests-eyebrow">Bắt đầu từ ý tưởng của bạn</span>
            <h2>Bạn chưa có yêu cầu đặt riêng</h2>
            <p>Chọn món len bạn yêu thích, kể ý tưởng và gửi cho cửa hàng. Shop sẽ cùng bạn hoàn thiện mẫu.</p>
            <Link className="my-requests-create" to="/custom-request"><span aria-hidden="true">＋</span> Tạo yêu cầu đầu tiên</Link>
          </div>
        )}
      </div>
    </section>
  )
}

export default MyCustomRequests
