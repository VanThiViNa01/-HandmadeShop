import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../services/api'
import { getOrderNextAction } from '../utils/orderActions'
import './AdminOrders.css'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const formatDateTime = (value) => value ? new Date(value).toLocaleString('vi-VN') : '—'

const getStatusClass = (value = '') => {
  if (value === 'cancelled') return 'danger'
  if (['completed', 'delivered'].includes(value)) return 'success'
  if (['confirmed', 'processing', 'ready', 'shipping'].includes(value)) return 'sage'
  return 'warning'
}

const statusOptions = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'pending', label: 'Chờ xác nhận / thanh toán' },
  { value: 'confirmed', label: 'Chờ lấy hàng' },
  { value: 'processing', label: 'Đang chuẩn bị (đơn cũ)' },
  { value: 'ready', label: 'Sẵn sàng giao hàng' },
  { value: 'shipping', label: 'Đang giao hàng' },
  { value: 'delivered', label: 'Đã giao hàng' },
  { value: 'completed', label: 'Hoàn thành' },
  { value: 'cancelled', label: 'Đã hủy' },
]

function AdminOrders() {
  const [orders, setOrders] = useState([])
  const [status, setStatus] = useState('')
  const [keyword, setKeyword] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busyOrderId, setBusyOrderId] = useState(null)
  const [transferReports, setTransferReports] = useState([])
  const [transferReportsError, setTransferReportsError] = useState('')

  const loadOrders = useCallback(async () => {
    const response = await api.get('/orders/admin/all', {
      params: { status, keyword },
    })
    setOrders(response.data.data || [])
  }, [keyword, status])

  const loadTransferReports = useCallback(async () => {
    try {
      const response = await api.get('/orders/admin/transfer-reports')
      setTransferReports(response.data.data || [])
      setTransferReportsError('')
    } catch (requestError) {
      setTransferReports([])
      setTransferReportsError(requestError.response?.data?.message || 'Chưa thể tải danh sách báo chuyển khoản.')
    }
  }, [])

  useEffect(() => {
    loadOrders().catch((requestError) => {
      setError(requestError.response?.data?.message || 'Không thể tải đơn hàng.')
    })
  }, [loadOrders])

  useEffect(() => { loadTransferReports() }, [loadTransferReports])

  const handleFilter = (event) => {
    event.preventDefault()
    setError('')
    loadOrders().catch((requestError) => {
      setError(requestError.response?.data?.message || 'Không thể tải đơn hàng.')
    })
  }

  const updateHandmadeStatus = async (order, action) => {
    if (!action || action.disabled || busyOrderId) return
    setError('')
    setMessage('')
    setBusyOrderId(order.id)
    try {
      await api.patch(`/orders/admin/${order.id}/status`, { order_status: action.nextStatus })
      setMessage(`Đã cập nhật đơn ${order.order_code}.`)
      await loadOrders()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể cập nhật trạng thái đơn.')
    } finally {
      setBusyOrderId(null)
    }
  }

  return (
    <section className="admin-page">
        <div className="admin-heading">
          <span className="section-eyebrow">Admin</span>
          <h1>Quản lý đơn hàng</h1>
          <p>Xem, lọc và cập nhật trạng thái đơn hàng.</p>
        </div>

        {error && <div className="alert alert-danger">{error}</div>}
        {message && <div className="alert alert-success" role="status">{message}</div>}

        <section className="admin-table-card admin-transfer-report-queue" aria-labelledby="transfer-report-queue-title">
          <div className="admin-transfer-report-queue__heading">
            <div><span className="section-eyebrow">ĐỐI SOÁT</span><h2 id="transfer-report-queue-title">Khách báo đã chuyển khoản</h2></div>
            <button className="btn btn-outline-custom" type="button" onClick={loadTransferReports}>Cập nhật</button>
          </div>
          {transferReportsError && <p className="alert alert-warning" role="status">{transferReportsError}</p>}
          {transferReports.length > 0 ? (
            <div className="table-responsive">
              <table className="table align-middle">
                <thead><tr><th>Mã đơn</th><th>Khách hàng</th><th>Số tiền</th><th>Thời gian báo</th><th></th></tr></thead>
                <tbody>{transferReports.map(report => (
                  <tr key={report.id}>
                    <td><strong>{report.order_code}</strong></td>
                    <td>{report.customer_name || 'Khách hàng'}</td>
                    <td><strong>{formatCurrency(report.amount)}</strong></td>
                    <td>{formatDateTime(report.reported_at)}</td>
                    <td className="text-end"><Link className="text-action" to={`/admin/orders/${report.order_id}`}>Xử lý</Link></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : !transferReportsError ? <p className="admin-order-empty-state">Hiện không có báo chuyển khoản nào đang chờ xử lý.</p> : null}
        </section>

        <form className="admin-filter-card" onSubmit={handleFilter}>
          <input
            className="form-control"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="Tìm theo mã đơn..."
          />
          <select
            className="form-select"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            {statusOptions.map((item) => (
              <option value={item.value} key={item.value}>{item.label}</option>
            ))}
          </select>
          <button className="btn btn-primary-custom" type="submit">Lọc</button>
        </form>

        <div className="admin-table-card">
          <div className="table-responsive">
            <table className="table align-middle">
              <thead>
                <tr>
                  <th>Mã đơn</th>
                  <th>Khách hàng</th>
                  <th>Tổng tiền</th>
                  <th>Trạng thái</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id}>
                    <td><strong>{order.order_code}</strong>{order.custom_request_id && <em className="custom-order-badge">Đặt làm riêng</em>}</td>
                    <td>
                      <strong>{order.customer_name}</strong>
                      <small>{order.customer_email}</small>
                    </td>
                    <td>{formatCurrency(order.total_amount)}</td>
                    <td>
                      <span className={`admin-status-badge ${getStatusClass(order.order_status)}`}>
                        {order.order_status_label}
                      </span>
                    </td>
                    <td className="text-end">
                      {(() => {
                        const action = getOrderNextAction(order)
                        if (!action) return null
                        return <button className="btn btn-sm btn-primary-custom me-2" type="button"
                          disabled={busyOrderId !== null || action.disabled}
                          title={action.helper || undefined}
                          onClick={() => updateHandmadeStatus(order, action)}>
                          {busyOrderId === order.id ? 'Đang cập nhật…' : action.label}
                        </button>
                      })()}
                      <Link className="text-action" to={`/admin/orders/${order.id}`}>Chi tiết</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {orders.length === 0 && <p>Chưa có đơn hàng nào.</p>}
        </div>
    </section>
  )
}

export default AdminOrders
