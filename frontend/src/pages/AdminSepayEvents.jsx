import { useCallback, useEffect, useState } from 'react'
import api from '../services/api'
import './AdminSepayEvents.css'

const PERSONAL_NOTE = 'Chủ tài khoản xác nhận đây là giao dịch cá nhân, không liên quan đến đơn hàng.'
const money = (value) => `${Number(value || 0).toLocaleString('vi-VN')}đ`
const dateTime = (value) => value ? new Date(value).toLocaleString('vi-VN') : '—'
const canMarkPersonal = (event) => event.environment === 'live'
  && event.transfer_type === 'in'
  && event.processing_status === 'needs_review'
  && event.review_status === 'open'
  && event.review_reason === 'INVALID_OR_MISSING_CODE'
  && !String(event.payment_code || '').trim()
  && event.payment_id == null
  && event.order_id_snapshot == null
  && event.order_code_snapshot == null

function AdminSepayEvents() {
  const [events, setEvents] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [savingId, setSavingId] = useState(null)
  const [notice, setNotice] = useState('')

  const loadEvents = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await api.get('/orders/admin/sepay-events/unresolved')
      setEvents(response.data?.data?.events || [])
    } catch {
      setError('Không thể tải sự kiện SePay cần đối soát. Hãy thử tải lại trang.')
    } finally {
      setLoading(false)
    }
  }, [])

  /* oxlint-disable react(set-state-in-effect) */
  useEffect(() => { loadEvents() }, [loadEvents])

  const markPersonal = async (event) => {
    const confirmed = window.confirm(`Xác nhận transaction ${event.transaction_id} (${money(event.transfer_amount)}) là giao dịch cá nhân, không thuộc bất kỳ đơn hàng nào? Thao tác này chỉ ghi audit cho event, không tạo payment hay sửa đơn.`)
    if (!confirmed) return
    setSavingId(event.id)
    setError('')
    setNotice('')
    try {
      await api.patch(`/orders/admin/sepay-events/${event.id}/personal-transfer`, {
        confirmation: 'PERSONAL_TRANSFER_NOT_ORDER_RELATED',
        transactionId: event.transaction_id,
        note: PERSONAL_NOTE,
      })
      setNotice(`Đã ghi nhận event ${event.id} là giao dịch cá nhân ngoài đơn hàng. Không có payment hoặc đơn hàng nào được thay đổi.`)
      await loadEvents()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể ghi nhận đối soát. Sự kiện vẫn được giữ nguyên.')
    } finally {
      setSavingId(null)
    }
  }

  return (
    <section className="admin-sepay-events">
      <header className="admin-sepay-events__header">
        <div>
          <div className="admin-sepay-events__breadcrumb">Quản trị <span>/</span> Đối soát SePay</div>
          <h1>Đối soát giao dịch SePay</h1>
          <p>Các sự kiện chưa được ghép với khoản thanh toán. Giao dịch không có mã vẫn được lưu để Admin tra soát.</p>
        </div>
        <button className="admin-sepay-events__refresh" type="button" onClick={loadEvents} disabled={loading}>Tải lại</button>
      </header>

      {notice && <p className="admin-sepay-events__notice" role="status">{notice}</p>}
      {error && <p className="admin-sepay-events__error" role="alert">{error}</p>}

      <div className="admin-sepay-events__table-wrap">
        <table>
          <thead><tr><th>Giao dịch</th><th>Nội dung chuyển khoản</th><th>Trạng thái đối soát</th><th>Thao tác</th></tr></thead>
          <tbody>
            {loading && <tr><td colSpan="4" className="admin-sepay-events__empty">Đang tải sự kiện…</td></tr>}
            {!loading && events.length === 0 && <tr><td colSpan="4" className="admin-sepay-events__empty">Không có sự kiện cần đối soát.</td></tr>}
            {!loading && events.map((event) => (
              <tr key={event.id}>
                <td>
                  <strong>{money(event.transfer_amount)}</strong>
                  <span>Transaction {event.transaction_id}</span>
                  <span>{dateTime(event.received_at)} · {event.environment === 'live' ? 'Live' : 'Test'}</span>
                </td>
                <td>
                  <strong>{event.payment_code || 'Không có mã đơn hợp lệ'}</strong>
                  <span>{event.transfer_type === 'in' ? 'Tiền vào' : event.transfer_type || 'Chưa xác định loại tiền'}</span>
                  {event.payment_stage_snapshot && <span>Giai đoạn: {event.payment_stage_snapshot}</span>}
                </td>
                <td>
                  <strong>{event.processing_status} · {event.review_status}</strong>
                  <span>{event.review_reason || 'Không có mã lý do'}</span>
                </td>
                <td>
                  {canMarkPersonal(event) ? (
                    <button type="button" className="admin-sepay-events__resolve" disabled={savingId === event.id} onClick={() => markPersonal(event)}>
                      {savingId === event.id ? 'Đang ghi audit…' : 'Xác nhận giao dịch cá nhân'}
                    </button>
                  ) : <span className="admin-sepay-events__locked">Cần tra soát theo trạng thái</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="admin-sepay-events__footnote">Chỉ event tiền vào đang mở, không có mã hoặc liên kết đơn/payment mới có thể được đánh dấu ngoài hệ thống. Các event sai tiền, sai giai đoạn, sai tài khoản hoặc chưa rõ nguyên nhân vẫn cần xử lý riêng.</p>
    </section>
  )
}

export default AdminSepayEvents
