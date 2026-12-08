import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { startBuyNow } from '../utils/buyNow'
import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'
import { recordRecommendationInteraction } from '../utils/recommendationContext'
import './ProductDetail.css'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const formatDate = (value) => {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('vi-VN')
}
const renderStars = (rating) => {
  const filled = Math.min(5, Math.max(0, Math.round(Number(rating || 0))))
  return '★'.repeat(filled) + '☆'.repeat(5 - filled)
}

const recentProductViewRequests = new Map()
const VIEW_REQUEST_COOLDOWN_MS = 30 * 60 * 1000

const recordProductView = (productId) => {
  const token = localStorage.getItem('token')
  recordRecommendationInteraction('view', productId, { notify: !token })
  if (!token) return

  let user = null
  try {
    user = JSON.parse(localStorage.getItem('user') || 'null')
  } catch {
    user = null
  }
  if (user?.role && user.role !== 'customer') return

  const userId = Number(user?.id)
  const key = Number.isSafeInteger(userId) && userId > 0 ? `${userId}:${productId}` : null
  const now = Date.now()
  if (key) {
    const previousRequestAt = recentProductViewRequests.get(key)
    if (previousRequestAt && now - previousRequestAt < VIEW_REQUEST_COOLDOWN_MS) return
    recentProductViewRequests.set(key, now)
  }

  api.post(`/recommendations/views/${productId}`)
    .then(() => window.dispatchEvent(new Event('recommendationsChanged')))
    .catch((requestError) => {
      if (key && recentProductViewRequests.get(key) === now) recentProductViewRequests.delete(key)
      const status = Number(requestError?.response?.status)
      const code = requestError?.response?.data?.code || requestError?.code || 'REQUEST_FAILED'
      console.warn('Product view tracking failed:', { status: status || undefined, code })
    })
}

function ProductDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [product, setProduct] = useState(null)
  const [relatedProducts, setRelatedProducts] = useState([])
  const [relatedLoading, setRelatedLoading] = useState(true)
  const [relatedError, setRelatedError] = useState(false)
  const [reviewSummary, setReviewSummary] = useState({ average_rating: 0, review_count: 0, reviews: [] })
  const [showAllReviews, setShowAllReviews] = useState(false)
  const [quantity, setQuantity] = useState(1)
  const [imageLoadFailed, setImageLoadFailed] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isAdding, setIsAdding] = useState(false)
  const [isBuyingNow, setIsBuyingNow] = useState(false)
  const [addingRelatedProductId, setAddingRelatedProductId] = useState(null)
  const [buyingRelatedProductId, setBuyingRelatedProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const relatedTrackRef = useRef(null)

  const scrollRelated = (direction) => {
    const track = relatedTrackRef.current
    if (track) track.scrollBy({ left: direction * track.clientWidth * 0.82, behavior: 'smooth' })
  }

  useEffect(() => {
    let isCurrent = true

    const fetchProduct = async () => {
      try {
        setIsLoading(true)
        setError('')

        const detailRequest = api.get(`/products/${id}`)
        const reviewsRequest = api.get(`/products/${id}/reviews`)
        detailRequest
          .then((response) => {
            if (!isCurrent) return
            const productId = Number(response.data?.data?.id)
            if (Number.isSafeInteger(productId) && productId > 0) recordProductView(productId)
          })
          .catch(() => {})
        const [detailResponse, reviewsResponse] = await Promise.all([detailRequest, reviewsRequest])

        if (!isCurrent) return
        const productData = detailResponse.data.data
        const reviewData = reviewsResponse.data.data || {}

        setProduct(productData)
        setQuantity(1)
        setImageLoadFailed(false)
        setReviewSummary({
          ...reviewData,
          average_rating: Number(reviewData.average_rating || 0),
          review_count: Number(reviewData.review_count || 0),
          reviews: Array.isArray(reviewData.reviews) ? reviewData.reviews : [],
        })
        setShowAllReviews(false)
        setRelatedLoading(true)
        setRelatedError(false)
        api.get(`/recommendations/similar/${productData.id}`)
          .then((response) => { if (isCurrent) setRelatedProducts(response.data?.data || []) })
          .catch(() => { if (isCurrent) { setRelatedProducts([]); setRelatedError(true) } })
          .finally(() => { if (isCurrent) setRelatedLoading(false) })
      } catch (requestError) {
        if (isCurrent) setError(requestError.response?.data?.message || 'Không thể tải chi tiết sản phẩm.')
      } finally {
        if (isCurrent) setIsLoading(false)
      }
    }

    fetchProduct()
    return () => { isCurrent = false }
  }, [id])

  const mainImageUrl = product?.image_url
    || product?.images?.find((image) => image?.is_primary && image?.image_url)?.image_url
    || product?.images?.find((image) => image?.image_url)?.image_url
    || ''
  const mainImageSrc = mainImageUrl ? getImageSrc(mainImageUrl) : ''

  const safeQuantity = Math.min(Math.max(Number(quantity) || 1, 1), Math.max(Number(product?.stock_quantity || 0), 1))
  const hasReviews = reviewSummary.review_count > 0
  const reviewDistribution = [5, 4, 3, 2, 1].map((rating) => ({
    rating,
    count: reviewSummary.reviews.filter((review) => Number(review.rating) === rating).length,
  }))

  const updateQuantity = (nextQuantity) => {
    if (!product) return
    setQuantity(Math.min(Math.max(nextQuantity, 1), Math.max(Number(product.stock_quantity || 0), 1)))
  }

  const handleToggleFavorite = async (event, item, source = 'related') => {
    event.preventDefault()
    event.stopPropagation()
    setMessage('')
    setError('')

    try {
      setFavoritingProductId(item.id)
      await toggleProductFavorite({
        product: item,
        api,
        navigate,
        onSuccess: (favorite) => {
          if (source === 'detail') {
            setProduct((current) => current ? { ...current, is_favorited: favorite.is_favorited, favorite_count: Number(favorite.favorite_count || 0) } : current)
          }
          setRelatedProducts((current) => applyFavoriteChange(current, favorite))
        },
        onMessage: setMessage,
        onError: setError,
      })
    } finally {
      setFavoritingProductId(null)
    }
  }

  const handleAddRelatedToCart = async (item) => {
    setMessage('')
    setError('')

    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }
    if (Number(item.stock_quantity || 0) < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }

    try {
      setAddingRelatedProductId(item.id)
      await api.post('/cart/items', { product_id: item.id, quantity: 1 })
      recordRecommendationInteraction('cart', item.id, { notify: false })
      window.dispatchEvent(new Event('cartChanged'))
      setMessage('Đã thêm sản phẩm gợi ý vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
    } finally {
      setAddingRelatedProductId(null)
    }
  }

  const handleBuyRelatedNow = (item) => {
    setMessage('')
    setError('')
    if (Number(item.stock_quantity || 0) < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }

    setBuyingRelatedProductId(item.id)
    startBuyNow(item.id, 1, navigate)
  }

  const handleAddToCart = async () => {
    setMessage('')
    setError('')

    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }
    if (!product || Number(product.stock_quantity || 0) < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }

    try {
      setIsAdding(true)
      const response = await api.post('/cart/items', { product_id: product.id, quantity: safeQuantity })
      recordRecommendationInteraction('cart', product.id, { notify: false })
      window.dispatchEvent(new Event('cartChanged'))
      setMessage(response.data.message || 'Đã thêm sản phẩm vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
    } finally {
      setIsAdding(false)
    }
  }

  const handleBuyNow = () => {
    setMessage('')
    setError('')
    if (!product || Number(product.stock_quantity || 0) < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }

    setIsBuyingNow(true)
    startBuyNow(product.id, safeQuantity, navigate)
  }

  if (isLoading) {
    return <section className="pd-page"><div className="pd-container"><div className="pd-state">Đang tải sản phẩm...</div></div></section>
  }

  if (!product) {
    return <section className="pd-page"><div className="pd-container">
      {error && <div className="pd-alert pd-alert-error" role="alert">{error}</div>}
      {!error && <div className="pd-state">Không tìm thấy sản phẩm.</div>}
      <Link className="pd-back-link" to="/products">Quay lại danh sách sản phẩm</Link>
    </div></section>
  }

  return (
    <main className="pd-page">
      <div className="pd-container">
        {error && <div className="pd-alert pd-alert-error" role="alert">{error}</div>}
        {message && <div className="pd-alert pd-alert-success" role="status">{message}</div>}

        <nav className="pd-breadcrumb" aria-label="Điều hướng">
          <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span>
          <Link to="/products">Sản phẩm</Link><span aria-hidden="true">/</span>
          <span aria-current="page">{product.name}</span>
        </nav>

        <section className="pd-product-layout" aria-labelledby="pd-product-title">
          <div className="pd-gallery-card">
            <div className="pd-main-image" aria-live="polite">
              {mainImageSrc && !imageLoadFailed
                ? <img src={mainImageSrc} alt={product.name} fetchPriority="high" decoding="async" onError={() => setImageLoadFailed(true)} />
                : <div className="pd-image-placeholder">Chưa có ảnh sản phẩm</div>}
            </div>
          </div>

          <section className="pd-buy-card">
            <div className="pd-category-row">
              {product.category_name && <span className="pd-category">{product.category_name}</span>}
            </div>

            <h1 id="pd-product-title">{product.name}</h1>
            <div className="pd-price">{formatCurrency(product.price)}</div>
            {product.description && product.description.length > 150 && <p className="pd-short-description">{`${product.description.slice(0, 147).trimEnd()}…`}</p>}

            <div className={`pd-stock${Number(product.stock_quantity || 0) < 1 ? ' is-out' : ''}`}>
              <span aria-hidden="true" />
              {Number(product.stock_quantity || 0) > 0 ? `Còn ${product.stock_quantity} sản phẩm` : 'Hết hàng'}
            </div>

            <div className="pd-purchase-row">
              <div className="pd-quantity-control">
                <span>Số lượng</span>
                <div className="pd-quantity-input">
                  <button type="button" aria-label="Giảm số lượng" onClick={() => updateQuantity(safeQuantity - 1)} disabled={safeQuantity <= 1}>−</button>
                  <input
                    aria-label="Số lượng"
                    type="number"
                    min="1"
                    max={product.stock_quantity}
                    value={safeQuantity}
                    onChange={(event) => updateQuantity(Number(event.target.value))}
                  />
                  <button type="button" aria-label="Tăng số lượng" onClick={() => updateQuantity(safeQuantity + 1)} disabled={safeQuantity >= Number(product.stock_quantity || 0)}>+</button>
                </div>
              </div>
              <div className="pd-subtotal"><span>Thành tiền</span><strong>{formatCurrency(Number(product.price || 0) * safeQuantity)}</strong></div>
            </div>

            <div className="pd-purchase-actions">
              <button className="pd-add-cart" type="button" disabled={isAdding || isBuyingNow || Number(product.stock_quantity || 0) < 1} onClick={handleAddToCart}>
                {isAdding ? 'Đang thêm...' : 'Thêm vào giỏ hàng'}
              </button>
              <button className="pd-buy-now" type="button" disabled={isAdding || isBuyingNow || Number(product.stock_quantity || 0) < 1} onClick={handleBuyNow}>
                {isBuyingNow ? 'Đang chuyển…' : 'Mua ngay'}
              </button>
            </div>
            <button
              className={`pd-favorite${product.is_favorited ? ' is-active' : ''}`}
              type="button"
              aria-label={product.is_favorited ? 'Bỏ yêu thích sản phẩm' : 'Thêm vào yêu thích'}
              aria-pressed={Boolean(product.is_favorited)}
              disabled={favoritingProductId === product.id}
              onClick={(event) => handleToggleFavorite(event, product, 'detail')}
            >
              {product.is_favorited ? '♥' : '♡'} <span>{product.is_favorited ? 'Đã yêu thích' : 'Yêu thích'}</span>
            </button>
          </section>
        </section>

        <section className="pd-custom-card">
          <div className="pd-custom-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false">
              <path d="m4 20 11.2-11.2M13.8 6.2l1.4-1.4a2.1 2.1 0 0 1 3 3l-1.4 1.4M5.5 18.5c2-.2 3.2.8 3.3 2.5M3.5 20.5l1.8-1.8" />
              <circle cx="17" cy="7" r=".75" />
            </svg>
          </div>
          <div className="pd-custom-copy">
            <h2>Tạo món quà mang dấu ấn riêng</h2>
            <p>Tùy chỉnh màu sắc, kích thước và chi tiết theo ý tưởng của bạn.</p>
          </div>
          <Link to={`/custom-request?product_id=${product.id}`}>Tùy chỉnh mẫu này <span aria-hidden="true">→</span></Link>
        </section>

        <div className="pd-lower-stack">
          {product.description && (
            <section className="pd-content-card" aria-labelledby="pd-description-title">
              <div className="pd-section-heading">
                <span className="pd-section-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" focusable="false"><path d="M5 4.75h9.5A3.5 3.5 0 0 1 18 8.25v11H8.5A3.5 3.5 0 0 0 5 22V4.75Z" /><path d="M5 18.5A3.5 3.5 0 0 1 8.5 15H18M9 9h5M9 12h5" /></svg>
                </span>
                <h2 id="pd-description-title">Mô tả sản phẩm</h2>
              </div>
              <p className="pd-description">{product.description}</p>
            </section>
          )}

          <section className="pd-reviews-section" aria-labelledby="pd-reviews-title">
            <div className="pd-section-header">
              <div>
                <span className="pd-section-kicker">Đánh giá sản phẩm</span>
                <h2 id="pd-reviews-title">Chia sẻ từ khách hàng</h2>
              </div>
            </div>
            <div className="pd-reviews-layout">
              <aside className="pd-review-overview" aria-label="Tổng quan đánh giá">
                <strong className="pd-review-average">{hasReviews ? reviewSummary.average_rating.toFixed(1) : '—'}</strong>
                <span className="pd-review-overview-stars" aria-label={`${reviewSummary.average_rating} trên 5 sao`}>{renderStars(reviewSummary.average_rating)}</span>
                <span className="pd-review-count">{reviewSummary.review_count} lượt đánh giá</span>
                <div className="pd-review-bars" aria-label="Phân bố đánh giá">
                  {reviewDistribution.map(({ rating, count }) => {
                    const percentage = reviewSummary.review_count > 0 ? Math.min(100, (count / reviewSummary.review_count) * 100) : 0
                    return <div className="pd-review-bar-row" key={rating}>
                      <span>{rating} sao</span>
                      <span className="pd-review-bar-track"><span style={{ width: `${percentage}%` }} /></span>
                      <span>{count}</span>
                    </div>
                  })}
                </div>
                <Link className="pd-review-action" to="/orders">Đánh giá sau khi mua</Link>
              </aside>
              <div className="pd-review-list">
                {reviewSummary.reviews.length ? (
                  <>
                    {(showAllReviews ? reviewSummary.reviews : reviewSummary.reviews.slice(0, 5)).map((review) => {
                      const reviewerName = String(review.customer_name || '').trim()
                      const initial = Array.from(reviewerName)[0]?.toLocaleUpperCase('vi-VN') || 'K'
                      return <article className="pd-review-card" key={review.id}>
                        <div className="pd-review-avatar" aria-hidden="true">{initial}</div>
                        <div className="pd-review-content">
                          <div className="pd-review-topline">
                            <strong>{reviewerName || 'Khách hàng'}</strong>
                            {formatDate(review.created_at) && <time dateTime={review.created_at}>{formatDate(review.created_at)}</time>}
                          </div>
                          <span className="pd-stars" aria-label={`${review.rating} trên 5 sao`}>{renderStars(review.rating)}</span>
                          {review.comment && <p>{review.comment}</p>}
                        </div>
                      </article>
                    })}
                    {reviewSummary.reviews.length > 5 && <button className="pd-reviews-more" type="button" onClick={() => setShowAllReviews((current) => !current)}>
                      {showAllReviews ? 'Thu gọn đánh giá' : `Xem thêm ${reviewSummary.reviews.length - 5} đánh giá`}
                    </button>}
                  </>
                ) : (
                  <div className="pd-empty-reviews">Chưa có đánh giá nào cho sản phẩm này.</div>
                )}
              </div>
            </div>
          </section>
        </div>

        {(relatedLoading || relatedProducts.length > 0 || relatedError) && (
          <section className="pd-related-section" aria-labelledby="pd-related-title">
            <div className="pd-section-header">
              <div><h2 id="pd-related-title">Sản phẩm tương tự</h2></div>
              <div className="pd-related-controls">
                {relatedProducts.length > 4 && <>
                  <button type="button" aria-label="Xem sản phẩm tương tự trước" onClick={() => scrollRelated(-1)}>‹</button>
                  <button type="button" aria-label="Xem sản phẩm tương tự tiếp theo" onClick={() => scrollRelated(1)}>›</button>
                </>}
                <Link to="/products">Xem tất cả <span aria-hidden="true">→</span></Link>
              </div>
            </div>
            {relatedLoading ? <p className="pd-state" role="status">Đang tìm sản phẩm phù hợp…</p> : relatedError ? <p className="pd-state" role="status">Chưa thể tải gợi ý lúc này. Bạn vẫn có thể xem toàn bộ sản phẩm.</p> : <div className="pd-related-grid" ref={relatedTrackRef}>
              {relatedProducts.map((item) => {
                const badge = getProductBadge(item)
                const itemHasReviews = Number(item.review_count || 0) > 0
                return (
                  <article className="pd-related-card home-product-card-new" key={item.id}>
                    <div className="pd-related-image home-product-image-new">
                      <Link to={`/products/${item.id}`} aria-label={`Xem ${item.name}`}>
                        {item.image_url ? <img src={getImageSrc(item.image_url)} alt={item.name} loading="lazy" decoding="async" /> : <span>Chưa có ảnh</span>}
                      </Link>
                      {badge && <small className="home-product-soldout">{badge}</small>}
                      <button
                        className={`home-product-favorite${item.is_favorited ? ' is-favorited' : ''}`}
                        type="button"
                        aria-label={item.is_favorited ? 'Bỏ yêu thích' : 'Thêm vào yêu thích'}
                        aria-pressed={Boolean(item.is_favorited)}
                        disabled={favoritingProductId === item.id}
                        onClick={(event) => handleToggleFavorite(event, item)}
                      >{item.is_favorited ? '♥ Đã thích' : '♡ Yêu thích'}</button>
                    </div>
                    <div className="pd-related-body home-product-info-new">
                      <small>{item.category_name || 'Len Handmade'}</small>
                      <h3><Link to={`/products/${item.id}`}>{item.name}</Link></h3>
                      <div className="home-product-price-row">
                        <strong>{formatCurrency(item.price)}</strong>
                        <span>{itemHasReviews && <span className="pd-stars" aria-hidden="true">{renderStars(item.average_rating)} </span>}{getProductRatingText(item)}</span>
                      </div>
                      <div className="home-product-action-row pd-related-action-row">
                        <button className="home-cart-button" type="button" disabled={addingRelatedProductId === item.id || buyingRelatedProductId === item.id || Number(item.stock_quantity || 0) < 1} onClick={() => handleAddRelatedToCart(item)}>
                          {addingRelatedProductId === item.id ? 'Đang thêm…' : 'Thêm giỏ'}
                        </button>
                        <button className="home-buy-button" type="button" disabled={addingRelatedProductId === item.id || buyingRelatedProductId === item.id || Number(item.stock_quantity || 0) < 1} onClick={() => handleBuyRelatedNow(item)}>
                          {buyingRelatedProductId === item.id ? 'Đang chuyển…' : 'Mua ngay'}
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>}
          </section>
        )}
      </div>
    </main>
  )
}

export default ProductDetail
