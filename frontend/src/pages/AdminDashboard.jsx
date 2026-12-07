import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import AdminIcon from '../admin/components/AdminIcon'
import api from '../services/api'
import './AdminDashboard.css'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN', { maximumFractionDigits: 0 }) + 'đ'
const formatDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN') : ''
const formatShortDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' }) : ''

const summaryCards = [
  { key: 'products', label: 'Sản phẩm', note: 'Đang quản lý', icon: 'package', tone: 'pink' },
  { key: 'orders', label: 'Đơn hàng', note: 'Tổng đơn đã tạo', icon: 'bag', tone: 'sage' },
  { key: 'customRequests', label: 'Đặt riêng', note: 'Yêu cầu handmade', icon: 'file', tone: 'cream' },
  { key: 'customers', label: 'Khách hàng', note: 'Tài khoản đã đăng ký', icon: 'users', tone: 'lavender' },
]

const quickActions = [
  { to: '/admin/products', label: 'Quản lý sản phẩm', icon: 'package' },
  { to: '/admin/orders', label: 'Xem đơn hàng', icon: 'bag' },
  { to: '/admin/custom-requests', label: 'Yêu cầu đặt riêng', icon: 'file' },
]

const getStatusClass = (value = '') => {
  const normalized = value.toLowerCase()

  if (normalized.includes('hủy') || normalized.includes('từ chối')) return 'danger'
  if (normalized.includes('hoàn thành') || normalized.includes('đã giao') || normalized.includes('đã duyệt')) return 'success'
  if (normalized.includes('xác nhận') || normalized.includes('tiếp nhận') || normalized.includes('trao đổi')) return 'sage'
  if (normalized.includes('chỉnh') || normalized.includes('bổ sung')) return 'pink'
  return 'warning'
}

function AdminDashboard() {
  const [dashboard, setDashboard] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  const [topProducts, setTopProducts] = useState([])
  const [topProductsRange, setTopProductsRange] = useState('30d')
  const [topProductsLoading, setTopProductsLoading] = useState(true)
  const [topProductsError, setTopProductsError] = useState('')
  const [topProductsReloadKey, setTopProductsReloadKey] = useState(0)

  useEffect(() => {
    let active = true
    const loadDashboard = async () => {
      setLoading(true)
      setError('')
      try {
        const response = await api.get('/admin/dashboard')
        if (active) setDashboard(response.data.data)
      } catch (requestError) {
        if (active) {
          setDashboard(null)
          setError(requestError.response?.data?.message || 'Không thể tải tổng quan Admin.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    loadDashboard()
    return () => { active = false }
  }, [reloadKey])

  useEffect(() => {
    let active = true
    const loadTopProducts = async () => {
      setTopProductsLoading(true)
      setTopProductsError('')
      try {
        const response = await api.get('/admin/dashboard/top-products', {
          params: { range: topProductsRange, limit: 5 }
        })
        if (active) setTopProducts(Array.isArray(response.data.data) ? response.data.data : [])
      } catch (requestError) {
        if (active) {
          setTopProducts([])
          setTopProductsError(requestError.response?.data?.message || 'Không thể tải sản phẩm bán chạy.')
        }
      } finally {
        if (active) setTopProductsLoading(false)
      }
    }
    loadTopProducts()
    return () => { active = false }
  }, [topProductsRange, topProductsReloadKey])

  const summary = dashboard?.summary || {}
  const needAttention = dashboard?.needAttention || {}
  const revenue = dashboard?.revenue || {}
  const revenueTrend = dashboard?.revenueTrend || []
  const orderStatusStats = dashboard?.orderStatusStats || []
  const maxTrendValue = Math.max(...revenueTrend.map((item) => Number(item.total || 0)), 1)
  const maxStatusValue = Math.max(...orderStatusStats.map((item) => Number(item.total || 0)), 1)
  const attentionTotal = (needAttention.pendingOrders || 0) + (needAttention.pendingCustomRequests || 0) + (needAttention.revisionRequests || 0)
  const expectedRevenue = Number(revenue.expected || 0)
  const receivableRevenue = Number(revenue.receivable || 0)
  const activeCollectedRevenue = Number(revenue.activeCollected || 0)
  const collectionRate = expectedRevenue > 0 ? Math.round((activeCollectedRevenue / expectedRevenue) * 100) : 0
  const receivableRate = expectedRevenue > 0 ? Math.round((receivableRevenue / expectedRevenue) * 100) : 0
  const activeOrderCount = Number(revenue.activeOrderCount || 0)
  const averageOrderValue = activeOrderCount > 0 ? expectedRevenue / activeOrderCount : 0
  const maxTopProductQuantity = Math.max(...topProducts.map((item) => Number(item.quantitySold || 0)), 1)

  const hero = (
    <div className="admin-dashboard-hero">
      <div>
        <span className="section-eyebrow">LEN NHÀ MÌNH · TỔNG QUAN</span>
        <h1>Xin chào, Admin</h1>
        <p>Một góc nhìn nhanh về đơn hàng, thanh toán và những việc cửa hàng cần xử lý.</p>
      </div>
      <div className="admin-dashboard-date">
        <span>Hôm nay</span>
        <strong>{new Date().toLocaleDateString('vi-VN')}</strong>
      </div>
    </div>
  )

  if (loading) {
    return <section className="admin-page admin-dashboard-page admin-dashboard-v2">{hero}<div className="admin-dashboard-load-state" role="status">Đang tải số liệu tổng quan…</div></section>
  }

  if (error || !dashboard) {
    return (
      <section className="admin-page admin-dashboard-page admin-dashboard-v2">
        {hero}
        <div className="admin-dashboard-load-state error" role="alert">
          <strong>Chưa thể tải số liệu</strong>
          <p>{error || 'Máy chủ chưa trả về dữ liệu tổng quan.'}</p>
          <button type="button" onClick={() => setReloadKey((value) => value + 1)}>Thử tải lại</button>
        </div>
      </section>
    )
  }

  return (
    <section className="admin-page admin-dashboard-page admin-dashboard-v2">
      {hero}

      <div className="admin-dashboard-section-heading">
        <div>
          <span className="section-eyebrow">CỬA HÀNG</span>
          <h2>Tổng quan nhanh</h2>
        </div>
        <p>Số liệu hiện tại theo từng khu vực quản lý</p>
      </div>
      <div className="admin-stat-grid admin-dashboard-stat-grid">
        {summaryCards.map((card) => (
          <article className={`admin-stat-card admin-dashboard-stat-card ${card.tone}`} key={card.key}>
            <div className="admin-stat-icon">
              <AdminIcon name={card.icon} />
            </div>
            <div>
              <span>{card.label}</span>
              <strong>{summary[card.key] ?? 0}</strong>
              <p>{card.note}</p>
            </div>
          </article>
        ))}
      </div>

      <div className="admin-dashboard-actions" aria-label="Lối tắt quản lý">
        {quickActions.map((action) => (
          <Link to={action.to} key={action.to}>
            <AdminIcon name={action.icon} />
            <span>{action.label}</span>
            <em aria-hidden="true">↗</em>
          </Link>
        ))}
      </div>

      <section className="admin-panel admin-revenue-panel">
        <div className="admin-panel-heading">
          <div>
            <span className="section-eyebrow">Thanh toán</span>
            <h2>Dòng tiền và giá trị đơn</h2>
          </div>
          <Link to="/admin/orders">Xem đơn hàng</Link>
        </div>

        <div className="admin-revenue-grid">
          <article className="admin-revenue-card primary">
            <span>Đã thu thực tế</span>
            <strong>{formatCurrency(revenue.collected)}</strong>
            <p>Tổng payment đã xác nhận, gồm cả khoản thuộc đơn đã hủy.</p>
          </article>
          <article className="admin-revenue-card">
            <span>Còn phải thu</span>
            <strong>{formatCurrency(revenue.receivable)}</strong>
            <p>Cộng phần còn thiếu của từng đơn chưa hủy; đã trừ tiền cọc.</p>
          </article>
          <article className="admin-revenue-card">
            <span>Tổng giá trị đơn hàng</span>
            <strong>{formatCurrency(revenue.expected)}</strong>
            <p>Tổng giá trị các đơn chưa hủy, gồm phí giao hàng.</p>
          </article>
          <article className="admin-revenue-card soft">
            <span>Thu hôm nay</span>
            <strong>{formatCurrency(revenue.today)}</strong>
            <p>Payment xác nhận hôm nay theo ngày của MariaDB.</p>
          </article>
          <article className="admin-revenue-card soft">
            <span>Thu trong tháng</span>
            <strong>{formatCurrency(revenue.thisMonth)}</strong>
            <p>Payment xác nhận từ đầu tháng theo ngày của MariaDB.</p>
          </article>
        </div>

        {(Number(revenue.cancelledCollected || 0) > 0 || Number(revenue.overCollected || 0) > 0) && (
          <div className="admin-revenue-reconciliation" role="note">
            <strong>Cần đối soát khoản thanh toán</strong>
            {Number(revenue.cancelledCollected || 0) > 0 && <p>{formatCurrency(revenue.cancelledCollected)} đã thu thuộc đơn đã hủy. Hãy kiểm tra tình trạng hoàn tiền; hệ thống hiện chưa có dữ liệu hoàn tiền để tự khấu trừ.</p>}
            {Number(revenue.overCollected || 0) > 0 && <p>{formatCurrency(revenue.overCollected)} tiền đã xác nhận vượt tổng giá trị các đơn còn hiệu lực.</p>}
          </div>
        )}

        <div className="admin-revenue-overview">
          <div className="admin-revenue-progress">
            <div>
              <span>Tiến độ thu tiền</span>
              <strong>{collectionRate}% đã thu</strong>
            </div>
            <em>
              <i style={{ width: `${Math.min(collectionRate, 100)}%` }}></i>
            </em>
            <p>{activeOrderCount === 0
              ? 'Chưa có đơn hàng còn hiệu lực để tính tiến độ thu tiền.'
              : `Đã xác nhận ${formatCurrency(activeCollectedRevenue)} trên tổng giá trị ${formatCurrency(expectedRevenue)} của các đơn còn hiệu lực. ${receivableRevenue > 0 ? `Còn phải thu ${formatCurrency(receivableRevenue)}.` : 'Không còn khoản phải thu.'}`}</p>
          </div>
          <div className="admin-revenue-mini">
            <span>Còn phải thu</span>
            <strong>{receivableRate}%</strong>
            <small>{formatCurrency(receivableRevenue)}</small>
          </div>
          <div className="admin-revenue-mini">
            <span>Giá trị đơn hàng trung bình</span>
            <strong>{formatCurrency(averageOrderValue)}</strong>
            <small>{formatCurrency(expectedRevenue)} chia {activeOrderCount} đơn chưa hủy</small>
          </div>
        </div>
      </section>

      <section className="admin-panel admin-top-products-panel" aria-labelledby="admin-top-products-title">
        <div className="admin-panel-heading admin-top-products-heading">
          <div>
            <span className="section-eyebrow">Sản phẩm</span>
            <h2 id="admin-top-products-title">Sản phẩm bán chạy</h2>
            <p>Sản phẩm trong đơn đã giao hoặc hoàn thành, xếp theo số lượng.</p>
          </div>
          <label className="admin-top-products-filter">
            <span>Thời gian</span>
            <select value={topProductsRange} onChange={(event) => setTopProductsRange(event.target.value)}>
              <option value="7d">7 ngày</option>
              <option value="30d">30 ngày</option>
              <option value="90d">90 ngày</option>
              <option value="all">Toàn bộ</option>
            </select>
          </label>
        </div>
        {topProductsLoading ? (
          <div className="admin-top-products-state" role="status">Đang tải sản phẩm bán chạy…</div>
        ) : topProductsError ? (
          <div className="admin-top-products-state error" role="alert">
            <span>{topProductsError}</span>
            <button type="button" onClick={() => setTopProductsReloadKey((value) => value + 1)}>Thử lại</button>
          </div>
        ) : topProducts.length === 0 ? (
          <div className="admin-top-products-state">Chưa có sản phẩm được giao hoặc hoàn thành trong khoảng thời gian này.</div>
        ) : (
          <>
          <div className="admin-top-products-columns" aria-hidden="true"><span>Sản phẩm</span><span>Số lượng bán</span><span>Doanh thu sản phẩm</span></div>
          <ol className="admin-top-products-list">
            {topProducts.map((product, index) => {
              const percent = Math.max((Number(product.quantitySold || 0) / maxTopProductQuantity) * 100, 4)
              return (
                <li className="admin-top-product-row" key={product.productId}>
                  <span className="admin-top-product-rank">{String(index + 1).padStart(2, '0')}</span>
                  <div className="admin-top-product-main">
                    <strong>{product.productName}</strong>
                    <span className="admin-top-product-track" aria-label={`${product.quantitySold} sản phẩm đã bán`}>
                      <i style={{ width: `${percent}%` }} />
                    </span>
                  </div>
                  <span className="admin-top-product-quantity">{product.quantitySold} đã bán</span>
                  <strong className="admin-top-product-revenue">{formatCurrency(product.revenue)}</strong>
                </li>
              )
            })}
          </ol>
          </>
        )}
      </section>

      <div className="admin-dashboard-grid admin-analytics-grid">
        <section className="admin-panel admin-chart-panel">
          <div className="admin-panel-heading">
            <div>
              <span className="section-eyebrow">Biểu đồ</span>
              <h2>Tiền đã thu 7 ngày</h2>
            </div>
          </div>

          <div className="admin-revenue-chart">
            {revenueTrend.length > 0 ? revenueTrend.map((item) => {
              const percent = Math.max((Number(item.total || 0) / maxTrendValue) * 100, item.total > 0 ? 8 : 0)

              return (
                <div className="admin-revenue-bar" key={item.date}>
                  <span>{formatCurrency(item.total)}</span>
                  <i style={{ height: `${percent}%` }}></i>
                  <small>{formatShortDate(item.date)}</small>
                </div>
              )
            }) : <p>Chưa có thanh toán đã xác nhận trong 7 ngày gần đây.</p>}
          </div>
        </section>

        <section className="admin-panel admin-status-panel">
          <div className="admin-panel-heading">
            <div>
              <span className="section-eyebrow">Đơn hàng</span>
              <h2>Phân bổ trạng thái</h2>
            </div>
          </div>

          <div className="admin-status-chart">
            {orderStatusStats.length > 0 ? orderStatusStats.map((item) => (
              <div className="admin-status-chart-row" key={item.status}>
                <div>
                  <strong>{item.label}</strong>
                  <span>{item.total} đơn</span>
                </div>
                <em><i style={{ width: `${Math.max((Number(item.total || 0) / maxStatusValue) * 100, 8)}%` }}></i></em>
              </div>
            )) : <p>Chưa có dữ liệu trạng thái đơn hàng.</p>}
          </div>
        </section>
      </div>

      <div className="admin-dashboard-grid admin-dashboard-main-grid">
        <section className="admin-panel admin-attention-panel">
          <div className="admin-panel-heading">
            <div>
              <span className="section-eyebrow">Cần xử lý</span>
              <h2>{attentionTotal} việc đang chờ</h2>
            </div>
            <Link to="/admin/custom-requests">Xem yêu cầu</Link>
          </div>

          <div className="admin-attention-list admin-attention-cards">
            <Link to="/admin/orders">
              <strong>{needAttention.pendingOrders ?? 0}</strong>
              <span>Đơn hàng chờ xác nhận</span>
              <em>›</em>
            </Link>
            <Link to="/admin/custom-requests">
              <strong>{needAttention.pendingCustomRequests ?? 0}</strong>
              <span>Yêu cầu handmade mới</span>
              <em>›</em>
            </Link>
            <Link to="/admin/custom-requests">
              <strong>{needAttention.revisionRequests ?? 0}</strong>
              <span>Yêu cầu cần phản hồi</span>
              <em>›</em>
            </Link>
          </div>
        </section>

        <section className="admin-panel admin-recent-panel">
          <div className="admin-panel-heading">
            <div>
              <span className="section-eyebrow">Đơn hàng</span>
              <h2>Gần đây</h2>
            </div>
            <Link to="/admin/orders">Xem tất cả</Link>
          </div>

          <div className="admin-mini-table admin-dashboard-list">
            {(dashboard?.recentOrders || []).map((order) => (
              <Link to={`/admin/orders/${order.id}`} className="admin-mini-row admin-dashboard-list-row" key={order.id}>
                <strong>{order.order_code}</strong>
                <span>{order.customer_name}</span>
                <span>{formatCurrency(order.total_amount)}</span>
                <em className={`admin-status-badge ${getStatusClass(order.order_status_label)}`}>
                  {order.order_status_label}
                </em>
                <small>{formatDate(order.created_at)}</small>
              </Link>
            ))}
            {dashboard?.recentOrders?.length === 0 && <p>Chưa có đơn hàng.</p>}
          </div>
        </section>
      </div>

      <section className="admin-panel admin-custom-request-panel">
        <div className="admin-panel-heading">
          <div>
            <span className="section-eyebrow">Đặt riêng</span>
            <h2>Yêu cầu Handmade gần đây</h2>
          </div>
          <Link to="/admin/custom-requests">Xem tất cả</Link>
        </div>

        <div className="admin-mini-table admin-dashboard-list custom-requests">
          {(dashboard?.recentCustomRequests || []).map((request) => (
            <Link
              to={`/admin/custom-requests/${request.id}`}
              className="admin-mini-row admin-dashboard-list-row custom"
              key={request.id}
            >
              <strong>{request.request_code}</strong>
              <span>{request.customer_name}</span>
              <span>{request.title}</span>
              <em className={`admin-status-badge ${getStatusClass(request.status_label)}`}>
                {request.status_label}
              </em>
              <small>{formatDate(request.created_at)}</small>
            </Link>
          ))}
          {dashboard?.recentCustomRequests?.length === 0 && <p>Chưa có yêu cầu Handmade.</p>}
        </div>
      </section>
    </section>
  )
}

export default AdminDashboard
