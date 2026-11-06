import { useEffect, useState } from 'react'
import api from '../services/api'
import { useNavigate } from 'react-router-dom'
import { isInternalNotificationPath } from '../utils/notificationLink'
import '../components/NotificationBell.css'

function Notifications() {
  const navigate = useNavigate()
  const [items, setItems] = useState([])
  const [available, setAvailable] = useState(true)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    api.get('/notifications', { params: { limit: 30 } }).then((response) => {
      if (!active) return
      const data = response.data?.data
      setAvailable(data?.available !== false)
      setItems(Array.isArray(data?.notifications) ? data.notifications : [])
    }).catch((requestError) => {
      if (active && requestError.response?.status === 401) {
        localStorage.removeItem('token')
        localStorage.removeItem('user')
        window.dispatchEvent(new Event('authChanged'))
        navigate('/login', { replace: true })
      } else if (active) setError('Không tải được thông báo.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [navigate])
  const open = async (item) => {
    if (!Number(item.is_read)) {
      try {
        await api.patch(`/notifications/${item.id}/read`)
        setItems((current) => current.map((entry) => String(entry.id) === String(item.id) ? { ...entry, is_read: 1 } : entry))
      } catch (requestError) {
        if (requestError.response?.status === 401) {
          localStorage.removeItem('token')
          localStorage.removeItem('user')
          window.dispatchEvent(new Event('authChanged'))
          navigate('/login', { replace: true })
          return
        }
      }
    }
    if (isInternalNotificationPath(item.target_url)) navigate(item.target_url)
  }
  return <main className="notification-page">
    <span className="section-eyebrow">CẬP NHẬT TỪ LEN NHÀ MÌNH</span>
    <h1>Thông báo</h1>
    <p>Theo dõi cập nhật yêu cầu handmade, đơn hàng và thanh toán.</p>
    {loading ? <div className="notification-popover__empty">Đang tải thông báo…</div>
      : error ? <div className="alert alert-warning" role="status">{error}</div>
        : !available ? <div className="notification-popover__empty"><strong>Thông báo chưa được cấu hình</strong><small>Quản trị viên cần cài đặt bảng thông báo.</small></div>
          : !items.length ? <div className="notification-popover__empty"><strong>Chưa có thông báo</strong><small>Tin mới sẽ xuất hiện tại đây.</small></div>
            : <ul className="notification-page__list">{items.map((item) => <li key={item.id}><button className={`notification-item ${Number(item.is_read) ? 'is-read' : 'is-unread'}`} type="button" onClick={() => open(item)}>
              <span className="notification-item__icon" aria-hidden="true">•</span><span className="notification-item__copy"><strong>{item.title}</strong><small>{item.message}</small><time>{item.created_at ? new Date(item.created_at).toLocaleString('vi-VN') : ''}</time></span>{!Number(item.is_read) && <i aria-label="Chưa đọc" />}
            </button></li>)}</ul>}
  </main>
}

export default Notifications
