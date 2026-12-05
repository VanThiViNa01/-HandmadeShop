import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { getCategoryAwareRecommendations } from '../utils/recommendProducts'
import { notifyOrderCompleted } from '../utils/recommendationEvents'
import { recordRecommendationInteraction } from '../utils/recommendationContext'
import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'
import './Orders.css'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const dateValue = (value) => {
  const date = value ? new Date(value) : null
  return date && !Number.isNaN(date.getTime())
    ? new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)
    : 'Ngày chưa cập nhật'
}

const paymentLabels = {
  unpaid: 'Chưa thanh toán',
  pending: 'Chờ xác nhận thanh toán',
  deposit_paid: 'Đã thanh toán cọc',
  paid: 'Đã thanh toán',
  failed: 'Thanh toán thất bại',
}

const orderStatusOrder = ['pending', 'confirmed', 'processing', 'ready', 'shipping', 'delivered', 'completed', 'cancelled']
const statusClass = (status = '') => {
  if (['cancelled', 'canceled'].includes(status)) return 'is-cancelled'
  if (['completed', 'delivered'].includes(status)) return 'is-complete'
  if (['shipping'].includes(status)) return 'is-shipping'
  if (['confirmed', 'processing', 'ready'].includes(status)) return 'is-active'
  return 'is-pending'
}

function OrderProduct({ item, orderId }) {
  const destination = item.product_id ? `/products/${item.product_id}` : `/orders/${orderId}`
  return (
    <div className="co-product">
      <Link className="co-product-image" to={destination} aria-label={`Xem ${item.product_name || 'sản phẩm'}`}>
        {item.image_url && <img src={getImageSrc(item.image_url)} alt={item.product_name || 'Sản phẩm trong đơn'} onError={(event) => {
          event.currentTarget.hidden = true
          const fallback = event.currentTarget.parentElement?.querySelector('.co-image-fallback')
          if (fallback) fallback.hidden = false
        }} />}
        <span className="co-image-fallback" hidden>LH</span>
      </Link>
      <div className="co-product-info">
        <strong>{item.product_name || 'Sản phẩm handmade'}</strong>
        <span>{`Số lượng: ${item.quantity || 1}`}</span>
      </div>
      <b className="co-product-price">{formatCurrency(item.subtotal ?? Number(item.price || 0) * Number(item.quantity || 0))}</b>
    </div>
  )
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
  const [reloadKey, setReloadKey] = useState(0)
  const [addingProductId, setAddingProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)
  const orderStatusesRef = useRef(new Map())

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login')
      return undefined
    }

    let active = true
    const loadOrders = async () => {
      setIsLoading(true)
      setError('')
      try {
        const orderResponse = await api.get('/orders')
        const baseOrders = orderResponse.data.data || []
        const detailedOrders = await Promise.all(baseOrders.map(async (order) => {
          try {
            const detailResponse = await api.get(`/orders/${order.id}`)
            return { ...order, ...detailResponse.data.data }
          } catch {
            return order
          }
        }))

        if (!active) return
        orderStatusesRef.current = new Map(detailedOrders.map((order) => [String(order.id), order.order_status]))
        setOrders(detailedOrders)

        // Recommendations are optional; a recommendation API failure must not hide order history.
        try {
          const productResponse = await api.get('/products')
          if (!active) return
          const products = productResponse.data.data || []
          const orderedItems = detailedOrders.flatMap((order) => order.items || [])
          const orderedProductIds = orderedItems.map((item) => Number(item.product_id)).filter(Boolean)
          setRecommendedProducts(getCategoryAwareRecommendations({
            products,
            referenceItems: orderedItems,
            excludeProductIds: orderedProductIds,
            limit: 5,
          }))
        } catch {
          if (active) setRecommendedProducts([])
        }
      } catch (requestError) {
        if (active) setError(requestError.response?.data?.message || 'Không thể tải đơn hàng. Vui lòng thử lại.')
      } finally {
        if (active) setIsLoading(false)
      }
    }

    loadOrders()
    return () => { active = false }
  }, [navigate, reloadKey])

  useEffect(() => {
    let active = true
    let inFlight = false
    const syncStatuses = async () => {
      if (!active || inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      try {
        const response = await api.get('/orders')
        if (!active) return
        const freshOrders = response.data.data || []
        let hasNewlyCompletedOrder = false
        freshOrders.forEach((item) => {
          const key = String(item.id)
          const previousStatus = orderStatusesRef.current.get(key)
          if (previousStatus && !['completed', 'delivered'].includes(previousStatus)
            && ['completed', 'delivered'].includes(item.order_status)) hasNewlyCompletedOrder = true
          orderStatusesRef.current.set(key, item.order_status)
        })
        if (hasNewlyCompletedOrder) notifyOrderCompleted()
        const freshById = new Map(freshOrders.map((item) => [String(item.id), item]))
        setOrders((current) => current.map((order) => {
          const fresh = freshById.get(String(order.id))
          return fresh ? {
            ...order,
            order_status: fresh.order_status,
            order_status_label: fresh.order_status_label,
            payment_status: fresh.payment_status,
            updated_at: fresh.updated_at,
          } : order
        }))
      } catch { /* Keep the last loaded status while temporarily offline. */ }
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

  const statusFilters = useMemo(() => {
    const present = new Map()
    orders.forEach((order) => {
      if (!order.order_status || present.has(order.order_status)) return
      present.set(order.order_status, order.order_status_label || order.order_status)
    })
    return [...present.entries()]
      .sort(([left], [right]) => {
        const leftIndex = orderStatusOrder.indexOf(left)
        const rightIndex = orderStatusOrder.indexOf(right)
        return (leftIndex < 0 ? orderStatusOrder.length : leftIndex) - (rightIndex < 0 ? orderStatusOrder.length : rightIndex)
      })
      .map(([value, label]) => ({ value, label }))
  }, [orders])

  const sortedOrders = useMemo(() => [...orders].sort((left, right) => {
    const leftDate = new Date(left.created_at || 0).getTime() || 0
    const rightDate = new Date(right.created_at || 0).getTime() || 0
    return rightDate - leftDate
  }), [orders])

  const filteredOrders = useMemo(() => {
    const searchText = keyword.trim().toLocaleLowerCase('vi')
    return sortedOrders.filter((order) => {
      const matchesStatus = activeStatus === 'all' || order.order_status === activeStatus
      const searchableCode = `${order.order_code || ''} ${order.custom_request_code || ''}`.toLocaleLowerCase('vi')
      return matchesStatus && (!searchText || searchableCode.includes(searchText))
    })
  }, [activeStatus, keyword, sortedOrders])

  const getStatusCount = (status) => status === 'all'
    ? orders.length
    : orders.filter((order) => order.order_status === status).length

  const retryLoad = () => {
    setIsLoading(true)
    setError('')
    setReloadKey((current) => current + 1)
  }

  const handleAddToCart = async (product) => {
    setMessage('')
    setError('')
    if (!localStorage.getItem('token')) { navigate('/login'); return }
    if (Number(product.stock_quantity || 0) < 1) { setError('Sản phẩm đã hết hàng.'); return }
    try {
      setAddingProductId(product.id)
      await api.post('/cart/items', { product_id: product.id, quantity: 1 })
      recordRecommendationInteraction('cart', product.id, { notify: false })
      window.dispatchEvent(new Event('cartChanged'))
      setMessage('Đã thêm sản phẩm vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
    } finally { setAddingProductId(null) }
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
    } finally { setFavoritingProductId(null) }
  }

  return (
    <main className="customer-orders-page">
      <div className="co-container">
        <nav className="co-breadcrumb" aria-label="Điều hướng">
          <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span><span>Đơn hàng của tôi</span>
        </nav>

        <header className="co-heading">
          <div>
            <span className="co-eyebrow">Tài khoản của bạn</span>
            <h1>Đơn hàng của tôi</h1>
            <p>Theo dõi trạng thái và lịch sử mua sắm của bạn.</p>
          </div>
          {!isLoading && !error && <span className="co-order-count">{orders.length} đơn hàng</span>}
        </header>

        {!error && orders.length > 0 && (
          <section className="co-toolbar" aria-label="Tìm kiếm và lọc đơn hàng">
            <label className="co-search">
              <span aria-hidden="true">⌕</span>
              <input
                type="search"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="Tìm theo mã đơn hàng"
                aria-label="Tìm theo mã đơn hàng"
              />
              {keyword && <button type="button" onClick={() => setKeyword('')} aria-label="Xóa từ khóa">×</button>}
            </label>
            <div className="co-status-filters" role="group" aria-label="Lọc theo trạng thái đơn hàng">
              <button type="button" className={activeStatus === 'all' ? 'is-selected' : ''} aria-pressed={activeStatus === 'all'} onClick={() => setActiveStatus('all')}>
                Tất cả <span>{orders.length}</span>
              </button>
              {statusFilters.map((status) => (
                <button type="button" key={status.value} className={activeStatus === status.value ? 'is-selected' : ''} aria-pressed={activeStatus === status.value} onClick={() => setActiveStatus(status.value)}>
                  {status.label} <span>{getStatusCount(status.value)}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {message && <div className="co-notice is-success" role="status">{message}</div>}
        {error && <div className="co-error" role="alert"><span>{error}</span><button type="button" onClick={retryLoad}>Thử lại</button></div>}

        {isLoading && <div className="co-skeleton-list" aria-label="Đang tải đơn hàng" aria-busy="true">
          {[0, 1, 2].map((item) => <div className="co-skeleton-card" key={item}><i /><div><i /><i /></div><i /></div>)}
        </div>}

        {!isLoading && !error && orders.length === 0 && (
          <div className="co-empty">
            <span className="co-empty-mark" aria-hidden="true">LH</span>
            <h2>Bạn chưa có đơn hàng nào</h2>
            <p>Những đơn hàng bạn đặt sẽ xuất hiện tại đây.</p>
            <Link className="co-primary-button" to="/products">Khám phá sản phẩm</Link>
          </div>
        )}

        {!isLoading && !error && orders.length > 0 && filteredOrders.length === 0 && (
          <div className="co-empty co-empty-compact">
            <h2>Không tìm thấy đơn hàng phù hợp</h2>
            <p>Thử đổi mã đơn hoặc xóa bộ lọc để xem lại lịch sử.</p>
            <button className="co-secondary-button" type="button" onClick={() => { setKeyword(''); setActiveStatus('all') }}>Xóa bộ lọc</button>
          </div>
        )}

        {!isLoading && !error && filteredOrders.length > 0 && (
          <div className="co-order-list">
            {filteredOrders.map((order) => {
              const items = order.items || []
              const visibleItems = items.slice(0, 2)
              const hiddenCount = Math.max(items.length - visibleItems.length, 0)
              const paymentLabel = paymentLabels[order.payment_status]
                || (!order.payment_status ? order.payment_status_label : '')
              return (
                <article className="co-order-card" key={order.id}>
                  <header className="co-card-header">
                    <div className="co-order-ident">
                      <span>ĐƠN HÀNG</span>
                      <strong>{order.order_code || `#${order.id}`}</strong>
                      <time dateTime={order.created_at || undefined}>Đặt ngày {dateValue(order.created_at)}</time>
                    </div>
                    <div className="co-badges">
                      <span className={`co-badge ${statusClass(order.order_status)}`}>{order.order_status_label || 'Đang cập nhật'}</span>
                      {paymentLabel && <span className="co-badge is-payment">{paymentLabel}</span>}
                    </div>
                  </header>

                  {order.custom_request_id && (
                    <Link className="co-handmade-link" to={`/custom-requests/${order.custom_request_id}`}>
                      Đơn đặt riêng · {order.custom_request_code || 'Xem yêu cầu handmade'} <span aria-hidden="true">↗</span>
                    </Link>
                  )}

                  <div className="co-card-content">
                    <div className="co-products">
                      {visibleItems.length > 0 ? visibleItems.map((item) => <OrderProduct key={item.id || `${order.id}-${item.product_id}`} item={item} orderId={order.id} />) : (
                        <div className="co-product co-handmade-product">
                          <div className="co-product-image" aria-hidden="true"><span>LH</span></div>
                          <div className="co-product-info"><strong>Đơn hàng handmade</strong><span>Xem chi tiết để biết thông tin sản phẩm.</span></div>
                        </div>
                      )}
                      {hiddenCount > 0 && <span className="co-more-items">+ {hiddenCount} sản phẩm khác</span>}
                    </div>
                    <div className="co-total">
                      <span>Tổng đơn hàng</span>
                      <strong>{formatCurrency(order.total_amount)}</strong>
                    </div>
                  </div>

                  <footer className="co-card-footer">
                    <span>{items.length || 1} sản phẩm</span>
                    <Link className="co-detail-button" to={`/orders/${order.id}`}>Xem chi tiết <span aria-hidden="true">→</span></Link>
                  </footer>
                </article>
              )
            })}
          </div>
        )}

        {recommendedProducts.length > 0 && !isLoading && (
          <section className="orders-recommend-section">
            <div className="orders-recommend-head">
              <div><span className="section-eyebrow">Gợi ý cho bạn</span><h2>Có thể bạn cũng thích</h2></div>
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
                      <div className="catalog-hover-actions"><span>Xem chi tiết</span><button type="button" disabled={addingProductId === product.id || Number(product.stock_quantity || 0) < 1} onClick={(event) => { event.preventDefault(); handleAddToCart(product) }}>+ Thêm giỏ hàng</button></div>
                    </Link>
                    <div className="catalog-hover-body"><h2>{product.name}</h2><p>★★★★★ <span>{getProductRatingText(product)}</span></p><strong>{formatCurrency(product.price)}</strong></div>
                  </article>
                )
              })}
            </div>
          </section>
        )}
      </div>
    </main>
  )
}

export default Orders
