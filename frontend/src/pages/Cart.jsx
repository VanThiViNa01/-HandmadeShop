import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import CheckoutProgress from '../components/CheckoutProgress'
import { getImageSrc } from '../utils/imageUrl'
import { getCategoryAwareRecommendations } from '../utils/recommendProducts'
import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'
import { recordRecommendationInteraction } from '../utils/recommendationContext'
import './CartRecommendations.css'
import './CartRedesign.css'

const SHIPPING_FEE = 30000

const formatCurrency = (value) => {
  return Number(value || 0).toLocaleString('vi-VN') + 'đ'
}

function Cart() {
  const navigate = useNavigate()
  const selectAllRef = useRef(null)
  const [cart, setCart] = useState({
    items: [],
    total_quantity: 0,
    total_amount: 0,
  })
  const [recommendedProducts, setRecommendedProducts] = useState([])
  const [selectedCartItemIds, setSelectedCartItemIds] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [isDeletingSelected, setIsDeletingSelected] = useState(false)
  const [addingProductId, setAddingProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadCart = async () => {
    const response = await api.get('/cart')
    setCart(response.data.data)
  }

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }

    const loadInitialData = async () => {
      try {
        const [cartResponse, productResponse] = await Promise.all([
          api.get('/cart'),
          api.get('/products'),
        ])
        const cartData = cartResponse.data.data
        const products = productResponse.data.data || []

        setCart(cartData)
        setRecommendedProducts(
          getCategoryAwareRecommendations({
            products,
            referenceItems: cartData.items || [],
            limit: 5,
          }),
        )
      } catch (requestError) {
        setError(
          requestError.response?.data?.message ||
            'Không thể tải giỏ hàng.',
        )
      } finally {
        setIsLoading(false)
      }
    }

    loadInitialData()
  }, [navigate])

  const selectedItems = cart.items.filter((item) =>
    selectedCartItemIds.includes(Number(item.cart_item_id)),
  )
  const selectedSubtotal = selectedItems.reduce(
    (sum, item) => sum + Number(item.subtotal || 0),
    0,
  )
  const selectedQuantity = selectedItems.reduce(
    (sum, item) => sum + Number(item.quantity || 0),
    0,
  )
  const selectedShippingFee = selectedItems.length > 0 ? SHIPPING_FEE : 0
  const selectedTotal = selectedSubtotal + selectedShippingFee
  const isAllSelected = cart.items.length > 0 && selectedItems.length === cart.items.length
  const isPartiallySelected = selectedItems.length > 0 && !isAllSelected

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = isPartiallySelected
    }
  }, [isPartiallySelected])

  const updateQuantity = async (item, quantity) => {
    setMessage('')
    setError('')

    if (quantity < 1) return

    try {
      const response = await api.put(`/cart/items/${item.cart_item_id}`, {
        quantity,
      })
      setCart(response.data.data)
      window.dispatchEvent(new Event('cartChanged'))
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          'Không thể cập nhật số lượng.',
      )
    }
  }

  const removeItem = async (itemId) => {
    setMessage('')
    setError('')

    try {
      const response = await api.delete(`/cart/items/${itemId}`)
      setCart(response.data.data)
      setSelectedCartItemIds((current) => current.filter((id) => id !== Number(itemId)))
      setMessage('Đã xóa sản phẩm khỏi giỏ hàng.')
      window.dispatchEvent(new Event('cartChanged'))
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          'Không thể xóa sản phẩm khỏi giỏ hàng.',
      )
    }
  }

  const deleteSelectedItems = async () => {
    setMessage('')
    setError('')

    if (selectedCartItemIds.length === 0) {
      setError('Vui lòng chọn sản phẩm cần xóa.')
      return
    }

    try {
      setIsDeletingSelected(true)
      await Promise.all(
        selectedCartItemIds.map((id) => api.delete(`/cart/items/${id}`)),
      )
      await loadCart()
      setSelectedCartItemIds([])
      setMessage('Đã xóa các sản phẩm đã chọn.')
      window.dispatchEvent(new Event('cartChanged'))
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          'Không thể xóa các sản phẩm đã chọn.',
      )
    } finally {
      setIsDeletingSelected(false)
    }
  }

  const toggleItemSelection = (cartItemId) => {
    const normalizedId = Number(cartItemId)
    setMessage('')
    setSelectedCartItemIds((current) => {
      if (current.includes(normalizedId)) {
        return current.filter((id) => id !== normalizedId)
      }
      return [...current, normalizedId]
    })
  }

  const toggleSelectAll = () => {
    setMessage('')
    if (isAllSelected) {
      setSelectedCartItemIds([])
      return
    }
    setSelectedCartItemIds(cart.items.map((item) => Number(item.cart_item_id)))
  }

  const handleCheckoutSelected = () => {
    setMessage('')
    setError('')

    if (selectedCartItemIds.length === 0) {
      setError('Vui lòng chọn ít nhất một sản phẩm để thanh toán.')
      return
    }

    sessionStorage.setItem(
      'checkoutCartItemIds',
      JSON.stringify(selectedCartItemIds),
    )
    navigate('/checkout', {
      state: { selectedCartItemIds, checkoutMode: 'cart' },
    })
  }

  const handleAddRecommendedToCart = async (product) => {
    setMessage('')
    setError('')

    if (product.stock_quantity < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }

    try {
      setAddingProductId(product.id)
      await api.post('/cart/items', {
        product_id: product.id,
        quantity: 1,
      })
      recordRecommendationInteraction('cart', product.id, { notify: false })
      await loadCart()
      setMessage('Đã thêm sản phẩm vào giỏ hàng.')
      window.dispatchEvent(new Event('cartChanged'))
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
    <section className="cart-page cart-polished-page cart-redesigned">
      <div className="container cart-polished-container">
        <nav className="cart-breadcrumb cart-polished-breadcrumb" aria-label="breadcrumb">
          <Link to="/">Trang chủ</Link>
          <span>/</span>
          <strong>Giỏ hàng</strong>
        </nav>

        <div className="cart-polished-heading">
          <div className="cart-polished-title">
            <span className="cart-polished-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" focusable="false">
                <path d="M5 8h14l1 12H4L5 8Z" />
                <path d="M9 9V6a3 3 0 0 1 6 0v3" />
              </svg>
            </span>
            <div>
              <span className="cart-polished-eyebrow">LEN NHÀ MÌNH · GIỎ HÀNG</span>
              <h1>Giỏ hàng của bạn</h1>
              <p>Những món len xinh đang chờ về nhà cùng bạn</p>
            </div>
          </div>
        </div>

        <CheckoutProgress currentStep={1} />

        {isLoading && <div className="alert alert-light">Đang tải giỏ hàng...</div>}
        {error && <div className="alert alert-danger">{error}</div>}
        {message && <div className="alert alert-success">{message}</div>}

        {!isLoading && cart.items.length === 0 && (
          <div className="cart-empty cart-empty-modern">
            <span className="cart-empty-icon" aria-hidden="true">
              <svg viewBox="0 0 48 48" focusable="false">
                <path d="M10 17h28l2 24H8l2-24Z" />
                <path d="M17 19v-6a7 7 0 0 1 14 0v6" />
                <path d="M19 28c2 2 8 2 10 0" />
              </svg>
            </span>
            <span className="cart-empty-eyebrow">MÓN LEN ĐANG CHỜ BẠN</span>
            <h2>Giỏ hàng đang trống</h2>
            <p>Hãy khám phá những món len thủ công xinh xắn và chọn món bạn yêu thích.</p>
            <Link className="cart-checkout-button" to="/products">
              Khám phá sản phẩm <span aria-hidden="true">→</span>
            </Link>
          </div>
        )}

        {!isLoading && cart.items.length > 0 && (
          <div className="cart-polished-layout">
            <section className="cart-polished-list">
              <div className="cart-polished-list-head">
                <label className="cart-polished-check-all">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    checked={isAllSelected}
                    onChange={toggleSelectAll}
                  />
                  <span>Chọn tất cả ({selectedItems.length}/{cart.items.length} sản phẩm)</span>
                </label>

                <button
                  type="button"
                  onClick={deleteSelectedItems}
                  disabled={selectedCartItemIds.length === 0 || isDeletingSelected}
                >
                  {isDeletingSelected ? 'Đang xóa...' : 'Xóa chọn'}
                </button>
              </div>

              <div className="cart-polished-items">
                {cart.items.map((item) => {
                  const productLink = item.product_id
                    ? `/products/${item.product_id}`
                    : '/products'
                  const checked = selectedCartItemIds.includes(Number(item.cart_item_id))

                  return (
                    <article className="cart-polished-item" key={item.cart_item_id}>
                      <label className="cart-polished-checkbox" aria-label={`Chọn ${item.name}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleItemSelection(item.cart_item_id)}
                        />
                      </label>

                      <Link className="cart-polished-image" to={productLink}>
                        {item.image_url ? (
                          <img src={getImageSrc(item.image_url)} alt={item.name} />
                        ) : (
                          <span>LH</span>
                        )}
                      </Link>

                      <div className="cart-polished-info">
                        <Link to={productLink}>{item.name}</Link>
                        <small>{item.category_name || 'Sản phẩm len'}</small>
                        <em>{Number(item.stock_quantity || 0) > 0 ? 'Còn hàng' : 'Hết hàng'}</em>
                      </div>

                      <strong className="cart-polished-price">{formatCurrency(item.price)}</strong>

                      <div className="cart-polished-quantity">
                        <button
                          type="button"
                          onClick={() => updateQuantity(item, item.quantity - 1)}
                          disabled={item.quantity <= 1}
                          aria-label="Giảm số lượng"
                        >
                          -
                        </button>
                        <span>{item.quantity}</span>
                        <button
                          type="button"
                          onClick={() => updateQuantity(item, item.quantity + 1)}
                          disabled={item.quantity >= item.stock_quantity}
                          aria-label="Tăng số lượng"
                        >
                          +
                        </button>
                      </div>


                      <button
                        className="cart-polished-remove"
                        type="button"
                        onClick={() => removeItem(item.cart_item_id)}
                        aria-label={`Xóa ${item.name}`}
                      >
                        Xóa
                      </button>
                    </article>
                  )
                })}
              </div>
            </section>

            <aside className="cart-polished-side">
              <div className="cart-polished-summary">
                <h2>TÓM TẮT ĐƠN HÀNG</h2>
                <div>
                  <span>Tạm tính ({selectedQuantity} sản phẩm)</span>
                  <strong>{formatCurrency(selectedSubtotal)}</strong>
                </div>
                <div>
                  <span>Phí vận chuyển</span>
                  <strong>{selectedItems.length > 0 ? formatCurrency(SHIPPING_FEE) : '0đ'}</strong>
                </div>
                <div className="cart-polished-total">
                  <span>TỔNG THANH TOÁN</span>
                  <strong>{formatCurrency(selectedTotal)}</strong>
                </div>
                <button
                  type="button"
                  onClick={handleCheckoutSelected}
                  disabled={selectedCartItemIds.length === 0}
                >
                  THANH TOÁN →
                </button>
                <Link to="/products">← Tiếp tục mua sắm</Link>
                {selectedCartItemIds.length === 0 && (
                  <p>Chọn ít nhất một sản phẩm để thanh toán.</p>
                )}
              </div>
            </aside>
          </div>
        )}

        {!isLoading && recommendedProducts.length > 0 && (
          <section className="cart-recommend-section cart-recommend-home-section">
            <div className="home-section-head split cart-recommend-home-head">
              <div>
                <span>Sản phẩm gợi ý</span>
                <h2>Có thể bạn cũng thích</h2>
              </div>
              <Link to="/products">Xem thêm sản phẩm</Link>
            </div>
            <div className="cart-recommend-home-grid">
              {recommendedProducts.slice(0, 5).map((product) => {
                const badge = getProductBadge(product)

                return (
                <article className="home-product-card home-product-card-new" key={product.id}>
                  <div className="home-product-image home-product-image-new cart-recommend-home-image">
                    <Link to={`/products/${product.id}`} aria-label={`Xem ${product.name}`}>
                    {product.image_url ? (
                      <img src={getImageSrc(product.image_url)} alt={product.name} />
                    ) : (
                      <span>Len Handmade</span>
                    )}
                    </Link>
                    {badge && <small className="home-product-soldout">{badge}</small>}
                    <button
                      aria-label={product.is_favorited ? 'Bỏ yêu thích' : 'Thêm vào yêu thích'}
                      aria-pressed={Boolean(product.is_favorited)}
                      className={`home-product-favorite${product.is_favorited ? ' is-favorited' : ''}`}
                      type="button"
                      disabled={favoritingProductId === product.id}
                      onClick={(event) => handleToggleFavorite(event, product)}
                    >{product.is_favorited ? '♥ Đã thích' : '♡ Yêu thích'}</button>
                  </div>
                  <div className="home-product-info home-product-info-new cart-recommend-home-info">
                    <small>{product.category_name || 'Len Handmade'}</small>
                    <h3><Link to={`/products/${product.id}`}>{product.name}</Link></h3>
                    <div className="home-product-price-row">
                      <strong>{formatCurrency(product.price)}</strong>
                      <span>{getProductRatingText(product)}</span>
                    </div>
                    <div className="home-product-action-row cart-recommend-home-actions">
                      <button
                        className="home-cart-button"
                        type="button"
                        disabled={addingProductId === product.id || product.stock_quantity < 1}
                        onClick={() => handleAddRecommendedToCart(product)}
                      >{addingProductId === product.id ? 'Đang thêm…' : 'Thêm giỏ'}</button>
                    </div>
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

export default Cart







