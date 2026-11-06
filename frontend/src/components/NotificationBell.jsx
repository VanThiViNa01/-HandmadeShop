import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../services/api'
import { isInternalNotificationPath } from '../utils/notificationLink'
import './NotificationBell.css'

const timeLabel = (value) => {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const seconds = Math.round((date.getTime() - Date.now()) / 1000)
  const rtf = new Intl.RelativeTimeFormat('vi', { numeric: 'auto' })
  if (Math.abs(seconds) < 60) return rtf.format(seconds, 'second')
  if (Math.abs(seconds) < 3600) return rtf.format(Math.round(seconds / 60), 'minute')
  if (Math.abs(seconds) < 86400) return rtf.format(Math.round(seconds / 3600), 'hour')
  if (Math.abs(seconds) < 604800) return rtf.format(Math.round(seconds / 86400), 'day')
  return date.toLocaleDateString('vi-VN')
}

const iconFor = (type = '') => type.includes('payment') || type.includes('deposit') ? '₫'
  : type.includes('order') || type.includes('shipping') || type.includes('production') ? '▣'
    : type.includes('revision') || type.includes('quotation') || type.includes('offer') ? '✦' : '♡'

function NotificationBell({ user }) {
  const navigate = useNavigate()
  const userId = user?.id
  const isAdmin = user?.role === 'admin'
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState([])
  const [unread, setUnread] = useState(0)
  const [available, setAvailable] = useState(true)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const rootRef = useRef(null)
  const loadingRef = useRef(false)
  const handleAuthExpired = useCallback(() => {
    localStorage.removeItem('token')
    localStorage.removeItem('user')
    window.dispatchEvent(new Event('authChanged'))
    navigate('/login', { replace: true })
  }, [navigate])

  const loadNotifications = useCallback(async () => {
    if (!userId || !localStorage.getItem('token') || loadingRef.current || document.hidden) return
    loadingRef.current = true
    setLoading(true)
    try {
      const response = await api.get('/notifications', { params: { limit: 8 } })
      const data = response.data?.data
      setAvailable(data?.available !== false)
      setItems(Array.isArray(data?.notifications) ? data.notifications : [])
      setUnread(Number(data?.unread_count) || 0)
      setError('')
    } catch (requestError) {
      setItems([])
      setUnread(0)
      if (requestError.response?.status === 401) handleAuthExpired()
      else setError('Không tải được thông báo.')
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }, [handleAuthExpired, userId])

  useEffect(() => {
    if (!userId || !localStorage.getItem('token')) return undefined
    const refreshWhenActive = () => { if (!document.hidden) loadNotifications() }
    refreshWhenActive()
    const timer = window.setInterval(refreshWhenActive, 25000)
    document.addEventListener('visibilitychange', refreshWhenActive)
    window.addEventListener('authChanged', refreshWhenActive)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshWhenActive)
      window.removeEventListener('authChanged', refreshWhenActive)
    }
  }, [userId, loadNotifications])

  useEffect(() => {
    if (!open) return undefined
    const closeOutside = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false) }
    const closeOnEscape = (event) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const markAllRead = async () => {
    try {
      await api.patch('/notifications/read-all')
      setItems((current) => current.map((item) => ({ ...item, is_read: 1 })))
      setUnread(0)
      setError('')
    } catch (requestError) {
      if (requestError.response?.status === 401) handleAuthExpired()
      else setError('Chưa thể đánh dấu đã đọc.')
    }
  }

  const openNotification = async (item) => {
    if (!Number(item.is_read)) {
      try {
        await api.patch(`/notifications/${item.id}/read`)
        setItems((current) => current.map((entry) => String(entry.id) === String(item.id) ? { ...entry, is_read: 1 } : entry))
        setUnread((count) => Math.max(0, count - 1))
      } catch (requestError) {
        if (requestError.response?.status === 401) handleAuthExpired()
        else setError('Chưa thể cập nhật trạng thái đã đọc.')
      }
    }
    setOpen(false)
    if (isInternalNotificationPath(item.target_url)) navigate(item.target_url)
  }

  if (!userId) return null
  const allNotificationsPath = isAdmin ? '/admin/notifications' : '/notifications'

  return <div className="notification-bell" ref={rootRef}>
    <button className="notification-bell__trigger" type="button" aria-label={`Thông báo${unread ? `, ${unread} chưa đọc` : ''}`}
      aria-expanded={open} onClick={() => { const next = !open; setOpen(next); if (next) loadNotifications() }}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg>
      {unread > 0 && <span className="notification-bell__badge">{unread > 99 ? '99+' : unread}</span>}
    </button>
    {open && <section className="notification-popover" aria-label="Thông báo">
      <header className="notification-popover__head">
        <div><strong>Thông báo</strong><small>{unread ? `${unread} chưa đọc` : 'Cập nhật từ shop'}</small></div>
        <button type="button" className="notification-popover__text-button" disabled={!unread || !available} onClick={markAllRead}>Đánh dấu tất cả đã đọc</button>
      </header>
      {!available ? <div className="notification-popover__empty"><span>♧</span><strong>Thông báo chưa được cấu hình</strong><small>Quản trị viên cần cài đặt bảng thông báo.</small></div>
        : error ? <div className="notification-popover__error" role="status">{error}</div>
          : loading && !items.length ? <div className="notification-popover__empty">Đang tải thông báo…</div>
            : !items.length ? <div className="notification-popover__empty"><span>♧</span><strong>Chưa có thông báo</strong><small>Tin mới sẽ xuất hiện tại đây.</small></div>
              : <ul className="notification-popover__list">{items.map((item) => <li key={item.id}>
                <button className={`notification-item ${Number(item.is_read) ? 'is-read' : 'is-unread'}`} type="button" onClick={() => openNotification(item)}>
                  <span className="notification-item__icon" aria-hidden="true">{iconFor(item.type)}</span>
                  <span className="notification-item__copy"><strong>{item.title}</strong><small>{item.message}</small><time>{timeLabel(item.created_at)}</time></span>
                  {!Number(item.is_read) && <i aria-label="Chưa đọc" />}
                </button>
              </li>)}</ul>}
      <footer className="notification-popover__foot"><button type="button" onClick={() => { setOpen(false); navigate(allNotificationsPath) }}>Xem tất cả</button></footer>
    </section>}
  </div>
}

export default NotificationBell
