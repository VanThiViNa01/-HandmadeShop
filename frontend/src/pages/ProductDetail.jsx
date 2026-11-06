import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { getCategoryAwareRecommendations } from '../utils/recommendProducts'
import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const renderStars = (rating) => '★'.repeat(Math.round(Number(rating || 0))) + '☆'.repeat(5 - Math.round(Number(rating || 0)))
const formatDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN') : ''

const careNotes = [
  'Giặt tay nhẹ với nước mát, không vò mạnh.',
  'Không dùng chất tẩy và tránh phơi trực tiếp dưới nắng gắt.',
  'Nắn lại form sản phẩm khi còn hơi ẩm để giữ dáng đẹp.',
]


function ProductDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [product, setProduct] = useState(null)
  const [relatedProducts, setRelatedProducts] = useState([])
  const [reviewSummary, setReviewSummary] = useState({ average_rating: 0, review_count: 0, reviews: [] })
  const [quantity, setQuantity] = useState(1)
  const [activeTab, setActiveTab] = useState('description')
  const [isLoading, setIsLoading] = useState(true)
  const [isAdding, setIsAdding] = useState(false)
  const [addingRelatedProductId, setAddingRelatedProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    const fetchProduct = async () => {
      try {
        setIsLoading(true)
        setError('')

        const [detailResponse, productsResponse, reviewsResponse] = await Promise.all([
          api.get(`/products/${id}`),
          api.get('/products'),
          api.get(`/products/${id}/reviews`),
        ])

        const productData = detailResponse.data.data
        const products = productsResponse.data.data || []

        setProduct(productData)
        setReviewSummary(reviewsResponse.data.data || { average_rating: 0, review_count: 0, reviews: [] })
        setRelatedProducts(
          getCategoryAwareRecommendations({
            products,
            referenceItems: [productData],
            excludeProductIds: [productData.id],
            limit: 4,
          }),
        )
      } catch (requestError) {
        setError(requestError.response?.data?.message || 'Không thể tải chi tiết sản phẩm.')
      } finally {
        setIsLoading(false)
      }
    }

    fetchProduct()
  }, [id])

  const primaryImage = useMemo(() => {
    if (!product) return ''

    const imageUrl = product.image_url || product.images?.[0]?.image_url
    return imageUrl ? getImageSrc(imageUrl) : ''
  }, [product])

  const safeQuantity = Math.min(Math.max(Number(quantity) || 1, 1), Number(product?.stock_quantity || 1))

  const updateQuantity = (nextQuantity) => {
    if (!product) return
    const maxQuantity = Math.max(Number(product.stock_quantity || 0), 1)
    setQuantity(Math.min(Math.max(nextQuantity, 1), maxQuantity))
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
      await api.post('/cart/items', {
        product_id: item.id,
        quantity: 1,
      })
      window.dispatchEvent(new Event('cartChanged'))
      setMessage('Đã thêm sản phẩm gợi ý vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
    } finally {
      setAddingRelatedProductId(null)
    }
  }
  const handleAddToCart = async (redirectToCart = false) => {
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
      const response = await api.post('/cart/items', {
        product_id: product.id,
        quantity: safeQuantity,
      })

      window.dispatchEvent(new Event('cartChanged'))

      if (redirectToCart) {
        navigate('/cart')
        return
      }

      setMessage(response.data.message || 'Đã thêm sản phẩm vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
    } finally {
      setIsAdding(false)
    }
  }

  if (isLoading) {
    return (
      <section className="product-detail-page product-detail-modern-page">
        <div className="container product-detail-container">
          <div className="alert alert-light">Đang tải sản phẩm...</div>
        </div>
      </section>
    )
  }

  return (
    <section className="product-detail-page product-detail-modern-page">
      <div className="container product-detail-container">
        {error && <div className="alert alert-danger">{error}</div>}
        {message && <div className="alert alert-success">{message}</div>}

        {product && (
          <>
            <nav className="detail-breadcrumb" aria-label="breadcrumb">
              <Link to="/">Trang chủ</Link>
              <span>/</span>
              <Link to="/products">Sản phẩm</Link>
              <span>/</span>
              <strong>{product.name}</strong>
            </nav>

            <div className="detail-premium-card">
              <div className="detail-premium-image-panel">
                <div className="detail-premium-image-frame">
                  {primaryImage ? <img src={primaryImage} alt={product.name} /> : <span>Len Handmade</span>}
                </div>
              </div>

              <aside className="detail-premium-info-panel">
                <div className="detail-premium-topline">
                  <span>{product.category_name || 'Len handmade'}</span>
                  <button type="button" disabled={favoritingProductId === product.id} onClick={(event) => handleToggleFavorite(event, product, 'detail')}>{product.is_favorited ? '♥' : '♡'}</button>
                </div>

                <h1>{product.name}</h1>
                <strong className="detail-premium-price">{formatCurrency(product.price)}</strong>
                <p>{product.description || 'Sản phẩm handmade bằng len mềm mại, được làm thủ công tỉ mỉ và phù hợp để làm quà tặng.'}</p>

                <div className="detail-premium-stock">
                  {product.stock_quantity > 0 ? `Còn ${product.stock_quantity} sản phẩm` : 'Hết hàng'}
                </div>

                <div className="detail-premium-option">
                  <label>Số lượng</label>
                  <div className="detail-premium-quantity">
                    <button type="button" onClick={() => updateQuantity(safeQuantity - 1)} disabled={safeQuantity <= 1}>-</button>
                    <input
                      aria-label="Số lượng"
                      type="number"
                      min="1"
                      max={product.stock_quantity}
                      value={safeQuantity}
                      onChange={(event) => updateQuantity(Number(event.target.value))}
                    />
                    <button type="button" onClick={() => updateQuantity(safeQuantity + 1)} disabled={safeQuantity >= Number(product.stock_quantity || 0)}>+</button>
                  </div>
                </div>

                <div className="detail-premium-actions">
                  <button type="button" disabled={isAdding || product.stock_quantity < 1} onClick={() => handleAddToCart(false)}>
                    {isAdding ? 'Đang thêm...' : 'Thêm vào giỏ hàng'}
                  </button>
                  <button type="button" disabled={isAdding || product.stock_quantity < 1} onClick={() => handleAddToCart(true)}>
                    Mua ngay
                  </button>
                </div>

                <div className="detail-premium-service-row">
                  <span>Handmade</span>
                  <span>Đóng gói đẹp</span>
                  <span>Có thể đặt riêng</span>
                </div>
              </aside>
            </div>

            <div className="detail-custom-box detail-custom-box-wide">
              <div>
                <span>Bạn thích mẫu này nhưng muốn thay đổi một chút?</span>
                <p>Chúng mình có thể làm phiên bản dành riêng cho bạn: đổi màu, đổi kích thước, thêm phụ kiện hoặc thêm tên/lời nhắn.</p>
                <div>
                  <small>Đổi màu</small>
                  <small>Đổi kích thước</small>
                  <small>Thêm chi tiết</small>
                </div>
              </div>
              <Link to={`/custom-request?product_id=${product.id}`}>Tùy chỉnh mẫu này</Link>
            </div>

            <section className="detail-info-tabs">
              <div className="detail-tab-buttons">
                <button className={activeTab === 'description' ? 'active' : ''} type="button" onClick={() => setActiveTab('description')}>Mô tả</button>
                <button className={activeTab === 'specs' ? 'active' : ''} type="button" onClick={() => setActiveTab('specs')}>Chi tiết</button>
                <button className={activeTab === 'care' ? 'active' : ''} type="button" onClick={() => setActiveTab('care')}>Bảo quản</button>
              </div>

              <div className="detail-tab-panel">
                {activeTab === 'description' && (
                  <div>
                    <h2>{product.name}</h2>
                    <p>{product.description || 'Một sản phẩm len nhỏ xinh được làm thủ công, phù hợp để trang trí góc học tập, góc làm việc hoặc làm quà tặng cá nhân hóa.'}</p>
                  </div>
                )}
                {activeTab === 'specs' && (
                  <dl>
                    <div><dt>Chất liệu</dt><dd>Len milk cotton, bông gòn</dd></div>
                    <div><dt>Kích thước</dt><dd>Tùy mẫu, có thể đặt riêng</dd></div>
                    <div><dt>Danh mục</dt><dd>{product.category_name || 'Len Handmade'}</dd></div>
                    <div><dt>Tồn kho</dt><dd>{product.stock_quantity} sản phẩm</dd></div>
                  </dl>
                )}
                {activeTab === 'care' && (
                  <ul>
                    {careNotes.map((note) => <li key={note}>{note}</li>)}
                  </ul>
                )}
              </div>
            </section>

            <section className="detail-story-section">
              <div className="detail-story-image">
                {primaryImage ? <img src={primaryImage} alt="Câu chuyện sản phẩm" /> : <span>Len Handmade</span>}
              </div>
              <div>
                <span className="section-eyebrow">Câu chuyện sản phẩm</span>
                <h2>Từ cuộn len đến món quà nhỏ</h2>
                <p>Mỗi sản phẩm được tạo nên từ từng mũi móc thủ công. Vì vậy, món đồ bạn nhận không chỉ là một sản phẩm có sẵn mà còn mang cảm giác ấm áp và riêng biệt.</p>
              </div>
            </section>

            <section className="detail-review-section">
              <div className="detail-section-title split">
                <div>
                  <span>Đánh giá sản phẩm</span>
                  <h2>Khách hàng nói gì?</h2>
                  <p className="product-review-summary">
                    <strong>{Number(reviewSummary.average_rating || 0).toFixed(1)} / 5</strong>
                    <span>{renderStars(reviewSummary.average_rating)}</span>
                    <em>{reviewSummary.review_count} đánh giá</em>
                  </p>
                </div>
                <Link className="detail-review-button" to="/orders">Đánh giá sau khi mua</Link>
              </div>
              {reviewSummary.reviews.length > 0 ? (
                <div className="detail-review-grid">
                  {reviewSummary.reviews.map((review) => (
                    <article key={review.id}>
                      <strong>{renderStars(review.rating)}</strong>
                      <p>{review.comment || 'Khách hàng chưa để lại nội dung đánh giá.'}</p>
                      <span>{review.customer_name || 'Khách hàng'} - {formatDate(review.created_at)}</span>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="review-empty-state">
                  <p>Chưa có đánh giá nào cho sản phẩm này.</p>
                </div>
              )}
            </section>

            <section className="detail-related-section cart-recommend-section product-detail-recommend-section">
              <div className="cart-recommend-head">
                <div>
                  <span className="section-eyebrow">Có thể bạn cũng thích</span>
                  <h2>Sản phẩm liên quan</h2>
                </div>
                <Link to="/products">Xem thêm sản phẩm</Link>
              </div>

              <div className="cart-recommend-grid cart-recommend-product-grid product-detail-recommend-grid">
                {relatedProducts.map((item) => {
                    const badge = getProductBadge(item)

                    return (
                  <article className="catalog-hover-card cart-recommend-product-card" key={item.id}>
                    <Link className="catalog-hover-image" to={`/products/${item.id}`}>
                      {item.image_url ? (
                        <img src={getImageSrc(item.image_url)} alt={item.name} />
                      ) : (
                        <span>Len Handmade</span>
                      )}
                      <button aria-label={item.is_favorited ? 'Bỏ yêu thích' : 'Yêu thích'} className={`catalog-heart ${item.is_favorited ? 'is-favorited' : ''}`} type="button" disabled={favoritingProductId === item.id} onClick={(event) => handleToggleFavorite(event, item)}>{item.is_favorited ? '♥' : '♡'}</button>
                      {badge && <small>{badge}</small>}
                      <div className="catalog-hover-actions">
                        <span>Xem chi tiết</span>
                        <button
                          type="button"
                          disabled={addingRelatedProductId === item.id || Number(item.stock_quantity || 0) < 1}
                          onClick={(event) => {
                            event.preventDefault()
                            handleAddRelatedToCart(item)
                          }}
                        >
                          + Thêm giỏ hàng
                        </button>
                      </div>
                    </Link>
                    <div className="catalog-hover-body">
                      <h2>{item.name}</h2>
                      <p>★★★★★ <span>{getProductRatingText(item)}</span></p>
                      <strong>{formatCurrency(item.price)}</strong>
                    </div>
                  </article>
                    )
                  })}
              </div>
            </section>
          </>
        )}
      </div>
    </section>
  )
}

export default ProductDetail





