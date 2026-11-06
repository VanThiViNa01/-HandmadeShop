import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { getCategoryAwareRecommendations } from '../utils/recommendProducts'
import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'

const statusTabs = [
  { label: 'Tất cả', value: 'all' },
  { label: 'Chờ xác nhận / thanh toán', value: 'pending' },
  { label: 'Chờ lấy hàng', value: 'confirmed' },
  { label: 'Đang chuẩn bị', value: 'processing', aliases: ['processing', 'ready'] },
  { label: 'Đang giao', value: 'shipping', aliases: ['shipping', 'delivered'] },
  { label: 'Hoàn thành', value: 'completed' },
  { label: 'Đã hủy', value: 'cancelled' },
]

const getStatusClass = (status = '') => {
  const normalized = status.toLowerCase()

  if (normalized.includes('hủy') || normalized.includes('cancel')) return 'cancelled'
  if (normalized.includes('giao') || normalized.includes('hoàn') || normalized.includes('completed')) return 'completed'
  if (normalized.includes('xác nhận') || normalized.includes('confirm')) return 'confirmed'
  if (normalized.includes('chờ') || normalized.includes('pending')) return 'pending'

  return 'processing'
}

const getPrimaryAction = (status = '') => {
  if (status === 'shipping' || status === 'delivered') return 'Theo dõi đơn'
  if (status === 'completed') return 'Xem lại đơn'
  if (status === 'cancelled') return 'Mua lại'
  return 'Xem chi tiết'
}

function Orders() {
  const navigate = useNavigate()
  const [orders, setOrders] = useState([])
  const [recommendedProducts, setRecommendedProducts] = useState([])
  const [activeStatus, setActiveStatus] = useState('all')
  const [keyword, setKeyword] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [addingProductId, setAddingProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }

    const loadOrders = async () => {
      try {
        const [orderResponse, productResponse] = await Promise.all([
          api.get('/orders'),
          api.get('/products'),
        ])
        const baseOrders = orderResponse.data.data || []
        const detailedOrders = await Promise.all(
          baseOrders.map(async (order) => {
            try {
              const detailResponse = await api.get(`/orders/${order.id}`)
              return { ...order, ...detailResponse.data.data }
            } catch {
              return order
            }
          })
        )
        const products = productResponse.data.data || []
        const orderedItems = detailedOrders.flatMap((order) => order.items || [])
        const orderedProductIds = orderedItems.map((item) => Number(item.product_id)).filter(Boolean)

        setOrders(detailedOrders)
        setRecommendedProducts(
          getCategoryAwareRecommendations({
            products,
            referenceItems: orderedItems,
            excludeProductIds: orderedProductIds,
            limit: 5,
          }),
        )
      } catch (requestError) {
        setError(requestError.response?.data?.message || 'Không thể tải đơn hàng.')
      } finally {
        setIsLoading(false)
      }
    }

    loadOrders()
  }, [navigate])

  useEffect(() => {
    let active = true
    let inFlight = false
    const syncStatuses = async () => {
      if (!active || inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      try {
        const response = await api.get('/orders')
        if (!active) return
        const freshById = new Map((response.data.data || []).map((item) => [String(item.id), item]))
        setOrders((current) => current.map((order) => {
          const fresh = freshById.get(String(order.id))
          return fresh ? { ...order, order_status: fresh.order_status, order_status_label: fresh.order_status_label,
            payment_status: fresh.payment_status, updated_at: fresh.updated_at } : order
        }))
      } catch { /* Keep the last visible state if a background refresh is temporarily unavailable. */ }
      finally { inFlight = false }
    }
    const timer = window.setInterval(syncStatuses, 20000)
    document.addEventListener('visibilitychange', syncStatuses)
    window.addEventListener('focus', syncStatuses)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncStatuses)
      window.removeEventListener('focus', syncStatuses)
    }
  }, [])

  const totalSpent = orders.reduce((sum, order) => sum + Number(order.total_amount || 0), 0)
  const handmadeCount = orders.filter((order) => order.custom_request_id).length

  const filteredOrders = useMemo(() => {
    const selectedTab = statusTabs.find((tab) => tab.value === activeStatus)
    const searchText = keyword.trim().toLowerCase()

    return orders.filter((order) => {
      const orderStatus = order.order_status || ''
      const matchesStatus = activeStatus === 'all'
        || orderStatus === activeStatus
        || selectedTab?.aliases?.includes(orderStatus)

      const itemText = (order.items || [])
        .map((item) => item.product_name)
        .join(' ')
        .toLowerCase()
      const matchesKeyword = !searchText
        || `${order.order_code || ''} ${order.custom_request_code || ''} ${itemText}`.toLowerCase().includes(searchText)

      return matchesStatus && matchesKeyword
    })
  }, [activeStatus, keyword, orders])

  const getTabCount = (tab) => tab.value === 'all'
    ? orders.length
    : orders.filter((order) => tab.value === order.order_status || tab.aliases?.includes(order.order_status)).length

  const handleAddToCart = async (product) => {
    setMessage('')
    setError('')

    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }

    if (Number(product.stock_quantity || 0) < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }

    try {
      setAddingProductId(product.id)
      await api.post('/cart/items', {
        product_id: product.id,
        quantity: 1,
      })
      window.dispatchEvent(new Event('cartChanged'))
      setMessage('Đã thêm sản phẩm vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
    } finally {
      setAddingProductId(null)
    }
  }

  const handleToggleFavorite = async (event, product) => {
    event.preventDefault()
    event.stopPropagation()
    setMessage('')
    setError('')

    try {
      setFavoritingProductId(product.id)
      await toggleProductFavorite({
        product,
        api,
        navigate,
        onSuccess: (favorite) => setRecommendedProducts((current) => applyFavoriteChange(current, favorite)),
        onMessage: setMessage,
        onError: setError,
      })
    } finally {
      setFavoritingProductId(null)
    }
  }

  return (
    <section className="orders-page orders-redesign-page">
      <div className="container">
        <nav className="orders-breadcrumb" aria-label="breadcrumb">
          <Link to="/">Trang chủ</Link>
          <span>/</span>
          <strong>Đơn hàng của tôi</strong>
        </nav>

        <div className="orders-hero orders-redesign-hero">
          <div className="page-title">
            <span className="section-eyebrow">Đơn hàng</span>
            <h1>Đơn hàng của tôi</h1>
            <p>Theo dõi và quản lý các món len bạn đã đặt.</p>
          </div>

          <div className="orders-overview">
            <article>
              <span>Tổng đơn</span>
              <strong>{orders.length}</strong>
            </article>
            <article>
              <span>Đặt riêng</span>
              <strong>{handmadeCount}</strong>
            </article>
            <article>
              <span>Tổng giá trị đơn</span>
              <strong>{formatCurrency(totalSpent)}</strong>
            </article>
          </div>
        </div>

        <div className="orders-filter-panel">
          <div className="orders-status-tabs" role="tablist" aria-label="Lọc đơn hàng theo trạng thái">
            {statusTabs.map((tab) => (
              <button
                className={activeStatus === tab.value ? 'active' : ''}
                key={tab.value}
                type="button"
                aria-pressed={activeStatus === tab.value}
                onClick={() => setActiveStatus(tab.value)}
              >
                <span>{tab.label}</span><small>{getTabCount(tab)}</small>
              </button>
            ))}
          </div>

          <label className="orders-search-box">
            <span>⌕</span>
            <input
              type="search"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="Tìm theo mã đơn hàng hoặc tên sản phẩm..."
            />
          </label>
        </div>

        {isLoading && <div className="alert alert-light">Đang tải đơn hàng...</div>}
        {message && <div className="alert alert-success">{message}</div>}
        {error && <div className="alert alert-danger">{error}</div>}

        {!isLoading && !error && orders.length === 0 && (
          <div className="cart-empty">
            <h2>Bạn chưa có đơn hàng nào</h2>
            <Link className="btn btn-primary-custom" to="/products">Tiếp tục mua sắm</Link>
          </div>
        )}

        {!isLoading && orders.length > 0 && filteredOrders.length === 0 && (
          <div className="cart-empty">
            <h2>Không tìm thấy đơn hàng phù hợp</h2>
            <button className="btn btn-outline-custom" type="button" onClick={() => { setKeyword(''); setActiveStatus('all') }}>
              Xem tất cả đơn hàng
            </button>
          </div>
        )}

        <div className="orders-card-list">
          {filteredOrders.map((order) => {
            const visibleItems = (order.items || []).slice(0, 2)
            const hiddenItemCount = Math.max(0, Number(order.items?.length || 0) - visibleItems.length)

            return (
              <article className={`order-modern-card order-modern-card--${order.order_status || 'unknown'}`} key={order.id}>
                <div className="order-modern-head">
                  <div>
                    <strong>Đơn hàng #{order.order_code}</strong>
                    <span>Đặt ngày {new Date(order.created_at).toLocaleDateString('vi-VN')}</span>
                  </div>
                  <span className={`status-pill ${getStatusClass(order.order_status_label || order.order_status)}`}>
                    {order.order_status_label || 'Đang cập nhật'}
                  </span>
                </div>

                {order.custom_request_id && (
                  <Link className="order-handmade-source" to={`/custom-requests/${order.custom_request_id}`}>
                    Đơn đặt riêng từ yêu cầu {order.custom_request_code}
                  </Link>
                )}

                <div className="order-modern-items">
                  {visibleItems.length > 0 ? visibleItems.map((item) => (
                    <div className="order-modern-item" key={item.id}>
                      <Link className="order-modern-image" to={item.product_id ? `/products/${item.product_id}` : `/orders/${order.id}`}>
                        {item.image_url ? <img src={getImageSrc(item.image_url)} alt={item.product_name} /> : <span>LH</span>}
                      </Link>
                      <div>
                        <strong>{item.product_name}</strong>
                        <span>Số lượng: {item.quantity}</span>
                      </div>
                      <b>{formatCurrency(item.subtotal || Number(item.price || 0) * Number(item.quantity || 0))}</b>
                    </div>
                  )) : (
                    <div className="order-modern-item is-empty">
                      <div className="order-modern-image"><span>LH</span></div>
                      <div>
                        <strong>Đơn hàng Handmade</strong>
                        <span>Xem chi tiết để biết thêm thông tin sản phẩm.</span>
                      </div>
                      <b>{formatCurrency(order.total_amount)}</b>
                    </div>
                  )}

                  {hiddenItemCount > 0 && <em>+ {hiddenItemCount} sản phẩm khác</em>}
                </div>

                <div className="order-modern-foot">
                  <span>{order.items?.length || 1} sản phẩm</span>
                  <div>
                    <small>Tổng đơn hàng</small>
                    <strong>{formatCurrency(order.total_amount)}</strong>
                  </div>
                  <div className="order-modern-actions">
                    <Link to={`/orders/${order.id}`}>{getPrimaryAction(order.order_status)} →</Link>
                    <Link className="secondary" to="/custom-request">Liên hệ shop</Link>
                  </div>
                </div>
              </article>
            )
          })}
        </div>

        {recommendedProducts.length > 0 && (
          <section className="orders-recommend-section">
            <div className="orders-recommend-head">
              <div>
                <span className="section-eyebrow">Gợi ý cho bạn</span>
                <h2>Có thể bạn cũng thích</h2>
              </div>
              <Link to="/products">Xem tất cả</Link>
            </div>

            <div className="catalog-grid catalog-hover-grid orders-recommend-grid">
              {recommendedProducts.map((product) => {
                    const badge = getProductBadge(product)

                    return (
                <article className="catalog-hover-card" key={product.id}>
                  <Link className="catalog-hover-image" to={`/products/${product.id}`}>
                    {product.image_url ? <img src={getImageSrc(product.image_url)} alt={product.name} /> : <span>Len Handmade</span>}
                    <button aria-label={product.is_favorited ? 'Bỏ yêu thích' : 'Yêu thích'} className={`catalog-heart ${product.is_favorited ? 'is-favorited' : ''}`} type="button" disabled={favoritingProductId === product.id} onClick={(event) => handleToggleFavorite(event, product)}>{product.is_favorited ? '♥' : '♡'}</button>
                    {badge && <small>{badge}</small>}
                    <div className="catalog-hover-actions">
                      <span>Xem chi tiết</span>
                      <button
                        type="button"
                        disabled={addingProductId === product.id || Number(product.stock_quantity || 0) < 1}
                        onClick={(event) => {
                          event.preventDefault()
                          handleAddToCart(product)
                        }}
                      >
                        + Thêm giỏ hàng
                      </button>
                    </div>
                  </Link>
                  <div className="catalog-hover-body">
                    <h2>{product.name}</h2>
                    <p>★★★★★ <span>{getProductRatingText(product)}</span></p>
                    <strong>{formatCurrency(product.price)}</strong>
                  </div>
                </article>
                )
              })}
            </div>
          </section>
        )}
      </div>
    </section>
  )
}

export default Orders



