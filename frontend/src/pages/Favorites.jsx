import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import ConfirmDialog from '../components/ConfirmDialog'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'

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

  useEffect(() => {
    const fetchFavorites = async () => {
      if (!localStorage.getItem('token')) {
        navigate('/login')
        return
      }

      try {
        const response = await api.get('/products/favorites')
        setProducts(response.data.data || [])
      } catch (requestError) {
        setError(requestError.response?.data?.message || 'Không thể tải danh sách yêu thích.')
      } finally {
        setIsLoading(false)
      }
    }

    fetchFavorites()
  }, [navigate])

  const handleAddToCart = async (product) => {
    setMessage('')
    setError('')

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

  const removeFavorite = async (product) => {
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

          setProducts((current) => current.map((item) => (
            Number(item.id) === Number(product.id)
              ? { ...item, is_favorited: favorite.is_favorited, favorite_count: Number(favorite.favorite_count || 0) }
              : item
          )))
        },
        onMessage: setMessage,
        onError: setError,
      })
      setFavoriteToRemove(null)
    } finally {
      setFavoritingProductId(null)
    }
  }

  const handleToggleFavorite = (event, product) => {
    event.preventDefault()
    event.stopPropagation()
    setFavoriteToRemove(product)
  }

  return (
    <section className="catalog-page catalog-redesign-page favorites-page">
      <div className="container catalog-container">
        <nav className="catalog-breadcrumb" aria-label="breadcrumb">
          <Link to="/">Trang chủ</Link>
          <span>/</span>
          <strong>Yêu thích</strong>
        </nav>

        <div className="catalog-heading catalog-hero-heading favorites-heading">
          <span className="section-eyebrow">Bộ sưu tập của bạn</span>
          <h1>Sản phẩm yêu thích</h1>
          <p>Những món len thủ công bạn đã lưu để xem lại hoặc đặt mua sau.</p>
          <strong>{isLoading ? 'Đang tải…' : `${products.length} sản phẩm đã lưu`}</strong>
        </div>

        {message && <div className="alert alert-success">{message}</div>}
        {isLoading && <div className="alert alert-light" role="status">Đang tải sản phẩm yêu thích…</div>}
        {error && <div className="alert alert-danger" role="alert">{error}</div>}

        {!isLoading && !error && products.length === 0 && (
          <div className="favorites-empty">
            <div className="favorites-empty-mark">♡</div>
            <div>
              <span className="section-eyebrow">Bộ sưu tập của bạn</span>
              <h2>Chưa có sản phẩm yêu thích</h2>
              <p>Lưu lại sản phẩm bạn thích rồi quay lại đây xem bất cứ lúc nào.</p>
              <Link to="/products">Khám phá sản phẩm</Link>
            </div>
          </div>
        )}

        {products.length > 0 && (
          <section aria-label="Danh sách sản phẩm yêu thích">
            <div className="catalog-result-head favorites-result-head">
              <h2>Sản phẩm đã lưu</h2>
              <span>{products.length} sản phẩm</span>
            </div>
          <div className="catalog-hover-grid favorites-products-grid">
            {products.map((product) => {
              const badge = getProductBadge(product)

              return (
                <article className="catalog-hover-card favorites-product-card" key={product.id}>
                  <div className="favorites-product-media">
                    <Link className="catalog-hover-image" to={`/products/${product.id}`} aria-label={`Xem ${product.name}`}>
                      {product.image_url ? <img src={getImageSrc(product.image_url)} alt={product.name} /> : <span>Len Handmade</span>}
                    </Link>
                    {badge && <small className="favorites-product-badge">{badge}</small>}
                    <button
                      aria-label="Bỏ yêu thích"
                      className="catalog-heart is-favorited"
                      type="button"
                      disabled={favoritingProductId === product.id}
                      onClick={(event) => handleToggleFavorite(event, product)}
                    >
                      ♥
                    </button>
                  </div>
                  <div className="catalog-hover-body favorites-product-body">
                    <h2><Link to={`/products/${product.id}`}>{product.name}</Link></h2>
                    <p>★★★★★ <span>{getProductRatingText(product)}</span></p>
                    <strong>{formatCurrency(product.price)}</strong>
                    <div className="favorite-product-actions">
                      <Link to={`/products/${product.id}`}>Xem chi tiết</Link>
                      <button
                        type="button"
                        disabled={addingProductId === product.id || Number(product.stock_quantity || 0) < 1}
                        onClick={() => handleAddToCart(product)}
                      >
                        Thêm giỏ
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
          message={favoriteToRemove ? `Sản phẩm "${favoriteToRemove.name}" sẽ được bỏ khỏi danh sách yêu thích của bạn.` : ''}
          confirmLabel="Bỏ yêu thích"
          tone="danger"
          isLoading={Boolean(favoriteToRemove && favoritingProductId === favoriteToRemove.id)}
          onCancel={() => setFavoriteToRemove(null)}
          onConfirm={() => removeFavorite(favoriteToRemove)}
        />
      </div>
    </section>
  )
}

export default Favorites
