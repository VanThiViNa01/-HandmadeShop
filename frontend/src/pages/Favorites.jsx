import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import ConfirmDialog from '../components/ConfirmDialog'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'
import { recordRecommendationInteraction } from '../utils/recommendationContext'
import './Favorites.css'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'

function Favorites() {
  const navigate = useNavigate()
  const [products, setProducts] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [addingProductId, setAddingProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)
  const [favoriteToRemove, setFavoriteToRemove] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login')
      return undefined
    }

    let active = true
    const fetchFavorites = async () => {
      setIsLoading(true)
      setError('')
      try {
        const response = await api.get('/products/favorites')
        if (active) setProducts(response.data.data || [])
      } catch (requestError) {
        if (active) setError(requestError.response?.data?.message || 'Không thể tải danh sách yêu thích.')
      } finally {
        if (active) setIsLoading(false)
      }
    }

    fetchFavorites()
    return () => { active = false }
  }, [navigate, reloadKey])

  const handleAddToCart = async (product) => {
    setMessage('')
    setError('')
    if (Number(product.stock_quantity || 0) < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }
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

  const removeFavorite = async (product) => {
    if (!product) return
    setMessage('')
    setError('')
    try {
      setFavoritingProductId(product.id)
      await toggleProductFavorite({
        product,
        api,
        navigate,
        onSuccess: (favorite) => {
          if (!favorite.is_favorited) {
            setProducts((current) => current.filter((item) => Number(item.id) !== Number(product.id)))
            return
          }
          setProducts((current) => current.map((item) => Number(item.id) === Number(product.id)
            ? { ...item, is_favorited: favorite.is_favorited, favorite_count: Number(favorite.favorite_count || 0) }
            : item))
        },
        onMessage: setMessage,
        onError: setError,
      })
      setFavoriteToRemove(null)
    } finally { setFavoritingProductId(null) }
  }

  const confirmRemove = (event, product) => {
    event.preventDefault()
    event.stopPropagation()
    setFavoriteToRemove(product)
  }

  const retry = () => {
    setIsLoading(true)
    setError('')
    setReloadKey((value) => value + 1)
  }

  return (
    <main className="favorites-view-page">
      <div className="fv-container">
        <nav className="fv-breadcrumb" aria-label="Điều hướng">
          <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span><span>Yêu thích</span>
        </nav>

        <header className="fv-heading">
          <div className="fv-heading-main">
            <h1><span className="fv-heading-heart" aria-hidden="true">♥</span>Sản phẩm yêu thích</h1>
            <p>Góc nhỏ lưu giữ những món len bạn yêu thương.</p>
            <span className="fv-heading-rule" aria-hidden="true" />
          </div>
        </header>

        {message && <div className="fv-notice" role="status">{message}</div>}
        {error && <div className="fv-error" role="alert"><span>{error}</span><button type="button" onClick={retry}>Thử lại</button></div>}

        {!isLoading && !error && <div className="fv-collection-toolbar">
          <span><strong>{products.length}</strong> sản phẩm đã lưu</span>
          <Link to="/products">Khám phá thêm <span aria-hidden="true">→</span></Link>
        </div>}

        {isLoading && <div className="fv-grid" aria-label="Đang tải sản phẩm yêu thích" aria-busy="true">
          {[0, 1, 2, 3].map((item) => <div className="fv-skeleton" key={item}><i /><span /><span /></div>)}
        </div>}

        {!isLoading && !error && products.length === 0 && (
          <section className="fv-empty">
            <span className="fv-empty-mark" aria-hidden="true">♡</span>
            <h2>Bộ sưu tập đang trống</h2>
            <p>Chạm vào biểu tượng trái tim ở sản phẩm bạn thích để lưu lại tại đây.</p>
            <Link className="fv-primary-button" to="/products">Khám phá sản phẩm</Link>
          </section>
        )}

        {!isLoading && !error && products.length > 0 && (
          <section aria-label="Danh sách sản phẩm yêu thích">
            <div className="fv-grid">
              {products.map((product) => {
                const badge = getProductBadge(product)
                const ratingText = getProductRatingText(product)
                const outOfStock = Number(product.stock_quantity || 0) < 1
                return (
                  <article className="home-product-card home-product-card-new fv-card" key={product.id}>
                    <div className="fv-media">
                      <Link className="home-product-image home-product-image-new fv-image-link" to={`/products/${product.id}`} aria-label={`Xem ${product.name}`}>
                        {product.image_url && <img src={getImageSrc(product.image_url)} alt={product.name} onError={(event) => {
                          event.currentTarget.hidden = true
                          const fallback = event.currentTarget.parentElement?.querySelector('.fv-image-fallback')
                          if (fallback) fallback.hidden = false
                        }} />}
                        <span className="fv-image-fallback" hidden={Boolean(product.image_url)}>Len Nhà Mình</span>
                      </Link>
                      <button
                        aria-label={`Bỏ ${product.name} khỏi yêu thích`}
                        className="home-product-favorite fv-remove-button"
                        type="button"
                        disabled={favoritingProductId === product.id}
                        onClick={(event) => confirmRemove(event, product)}
                      >♥ Đã thích</button>
                      {badge && <span className="home-product-soldout">{badge}</span>}
                    </div>
                    <div className="home-product-info home-product-info-new fv-card-body">
                      <small>{product.category_name || 'Len Handmade'}</small>
                      <h3><Link to={`/products/${product.id}`}>{product.name}</Link></h3>
                      <div className="home-product-price-row">
                        <strong>{formatCurrency(product.price)}</strong>
                        <span>{ratingText}</span>
                      </div>
                      <div className="home-product-action-row">
                        <Link className="home-cart-button" to={`/products/${product.id}`}>Xem chi tiết</Link>
                        <button className="home-buy-button" type="button" disabled={addingProductId === product.id || outOfStock} onClick={() => handleAddToCart(product)}>
                          {addingProductId === product.id ? 'Đang thêm…' : 'Thêm giỏ'}
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        )}

        <ConfirmDialog
          open={Boolean(favoriteToRemove)}
          title="Bỏ sản phẩm yêu thích?"
          message={favoriteToRemove ? `Sản phẩm “${favoriteToRemove.name}” sẽ được bỏ khỏi danh sách yêu thích của bạn.` : ''}
          confirmLabel="Bỏ yêu thích"
          tone="danger"
          isLoading={Boolean(favoriteToRemove && favoritingProductId === favoriteToRemove.id)}
          onCancel={() => setFavoriteToRemove(null)}
          onConfirm={() => removeFavorite(favoriteToRemove)}
        />
      </div>
    </main>
  )
}

export default Favorites
