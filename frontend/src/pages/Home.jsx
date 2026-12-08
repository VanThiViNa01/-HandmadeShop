import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { startBuyNow } from '../utils/buyNow'
import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'
import { formatVoucherExpiry, formatVoucherOffer, formatVoucherVnd, getVoucherProgramLabel } from '../utils/voucherDisplay'
import { getRecommendationContext, recordRecommendationInteraction } from '../utils/recommendationContext'
import './HomeCategories.css'
import './HomeVouchers.css'
import './HomeRecommendations.css'
import './HomeCustom.css'

const heroImages = [
  '/images/home-hero-main-new.webp',
  'https://images.unsplash.com/photo-1676097880772-63b75f95c1c0?auto=format&fit=crop&w=900&q=90',
  'https://i.etsystatic.com/56004773/r/il/2788dc/6483994068/il_1080xN.6483994068_ljqi.jpg',
]

const fallbackCategoryImages = [
  heroImages[0],
  heroImages[1],
  'https://images.unsplash.com/photo-1618354691373-d851c5c3a990?auto=format&fit=crop&w=600&q=85',
  heroImages[2],
  'https://images.unsplash.com/photo-1606722590583-6951b5ea92ad?auto=format&fit=crop&w=600&q=85',
  'https://images.unsplash.com/photo-1516762689617-e1cffcef479d?auto=format&fit=crop&w=600&q=85',
]

const fallbackCategories = [
  ['Thú len', fallbackCategoryImages[0]],
  ['Hoa len', fallbackCategoryImages[1]],
  ['Móc khóa', fallbackCategoryImages[2]],
  ['Túi len', fallbackCategoryImages[3]],
  ['Trang trí', fallbackCategoryImages[4]],
  ['Phụ kiện', fallbackCategoryImages[5]],
]

const getCategoryImage = (category, index) => {
  const name = `${category.name || ''} ${category.slug || ''}`.toLowerCase()

  if (name.includes('hoa')) return fallbackCategoryImages[1]
  if (name.includes('moc') || name.includes('móc')) return fallbackCategoryImages[2]
  if (name.includes('tui') || name.includes('túi')) return fallbackCategoryImages[3]
  if (name.includes('trang')) return fallbackCategoryImages[4]
  if (name.includes('phu') || name.includes('phụ')) return fallbackCategoryImages[5]
  if (name.includes('thu') || name.includes('thú')) return fallbackCategoryImages[0]

  return fallbackCategoryImages[index % fallbackCategoryImages.length]
}

const processSteps = [
  ['01', 'Gửi yêu cầu', 'Khách gửi ảnh mẫu, mô tả, màu sắc và kích thước mong muốn.', 'Gửi ý tưởng'],
  ['02', 'Shop tư vấn', 'Shop xem yêu cầu và trao đổi lại về mẫu, chất liệu, màu sắc.', 'Gửi ý tưởng'],
  ['03', 'Nhận mẫu thiết kế', 'Shop gửi hình hoặc mẫu dự kiến để khách xem trước.', 'Chốt thiết kế'],
  ['04', 'Báo giá & xác nhận', 'Khách nhận báo giá và xác nhận đặt sản phẩm.', 'Chốt thiết kế'],
  ['05', 'Tiến hành làm', 'Shop bắt đầu làm sản phẩm và cập nhật trạng thái.', 'Nhận sản phẩm'],
  ['06', 'Hoàn thiện & giao hàng', 'Kiểm tra sản phẩm, đóng gói và giao cho khách.', 'Nhận sản phẩm'],
]



const occasionGuides = [
  {
    title: 'Quà sinh nhật',
    description: 'Thú len, móc khóa và bó hoa nhỏ xinh để tặng người thân.',
    image: '/images/about-gallery-01.webp',
    to: '/products',
    search: 'thú len',
    tag: 'Dễ thương',
    action: 'Khám phá',
  },
  {
    title: 'Quà kỷ niệm',
    description: 'Hoa len và set quà giữ được lâu, hợp những dịp thật đặc biệt.',
    image: '/images/about-gallery-02.webp',
    to: '/products',
    search: 'hoa len',
    tag: 'Lưu giữ lâu',
    action: 'Khám phá',
  },
  {
    title: 'Phụ kiện đi chơi',
    description: 'Túi len, móc khóa và món nhỏ phối cùng outfit hằng ngày.',
    image: '/images/about-gallery-03.webp',
    to: '/products',
    search: 'túi len',
    tag: 'Nổi bật',
    action: 'Khám phá',
  },
  {
    title: 'Ý tưởng riêng',
    description: 'Gửi ảnh mẫu, chọn màu và để shop làm món đồ chỉ dành cho bạn.',
    image: '/images/about-gallery-04.webp',
    to: '/custom-request',
    tag: 'Cá nhân hóa',
    action: 'Tùy chỉnh',
  },
]
const trustReasons = [
  ['handmade', 'Làm thủ công', 'Từng mũi len được hoàn thiện cẩn thận.'],
  ['custom', 'Thiết kế riêng', 'Linh hoạt theo màu sắc, kích thước và ý tưởng.'],
  ['material', 'Chất liệu tốt', 'Ưu tiên sợi len mềm, an toàn và bền màu.'],
  ['package', 'Đóng gói đẹp', 'Gói quà chỉn chu, phù hợp để tặng người thân.'],
  ['support', 'Hỗ trợ tận tâm', 'Trao đổi rõ ràng trong suốt quá trình đặt hàng.'],
]

const trustIconLabels = {
  handmade: '✦',
  custom: '✎',
  material: '✓',
  package: '▣',
  support: '♡',
}

const customerReviews = [
  ['Minh Anh', 'Móc khóa len rất xinh, màu lên đúng như mình yêu cầu. Shop tư vấn nhẹ nhàng và gửi ảnh mẫu trước khi làm.'],
  ['Hoài Thương', 'Mình đặt thú len làm quà sinh nhật, đóng gói đẹp và sản phẩm nhìn còn đáng yêu hơn ảnh.'],
  ['Gia Hân', 'Hoa len chắc tay, màu dịu, giao đúng hẹn. Sẽ quay lại đặt thêm mẫu riêng.'],
]

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const getRecommendationIdentity = () => {
  const token = localStorage.getItem('token')
  if (!token) return 'guest'
  try {
    const user = JSON.parse(localStorage.getItem('user') || 'null')
    return `${user?.id || 'authenticated'}:${token}`
  } catch {
    return `authenticated:${token}`
  }
}

const VoucherTypeIcon = ({ type }) => {
  if (type === 'free_shipping') {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7h11v10H3zM14 10h4l3 3v4h-7z"/><circle cx="7.5" cy="18" r="1.5"/><circle cx="18" cy="18" r="1.5"/></svg>
  }
  if (type === 'percent') {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 16 8-8M8.3 8.4h.1M15.6 15.7h.1" strokeWidth="2.7"/></svg>
  }
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20.6 13.2 13.2 20.6a2 2 0 0 1-2.8 0L3.4 13.6a2 2 0 0 1 0-2.8l7.4-7.4a2 2 0 0 1 1.4-.6h6.4a2 2 0 0 1 2 2v6.4a2 2 0 0 1 0 2Z"/><circle cx="16.5" cy="7.5" r="1"/></svg>
}

const getRecommendationIcon = (reasonCode = '') => {
  if (reasonCode.includes('favorite')) return 'favorite'
  if (reasonCode.includes('view')) return 'view'
  if (reasonCode.includes('purchase') || reasonCode.includes('order')) return 'purchase'
  if (reasonCode.includes('cart')) return 'cart'
  if (reasonCode.includes('complementary')) return 'tools'
  if (reasonCode.includes('category')) return 'category'
  if (reasonCode.includes('price')) return 'price'
  return 'popular'
}

const RecommendationReasonIcon = ({ reasonCode }) => {
  const icon = getRecommendationIcon(reasonCode)
  const common = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.7 }
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {icon === 'favorite' && <path {...common} d="M20.3 8.7c0 4.3-8.3 10-8.3 10s-8.3-5.7-8.3-10A4.2 4.2 0 0 1 12 6.4a4.2 4.2 0 0 1 8.3 2.3Z" />}
    {icon === 'view' && <><path {...common} d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z" /><circle {...common} cx="12" cy="12" r="2.5" /></>}
    {icon === 'purchase' && <><circle {...common} cx="12" cy="12" r="9" /><path {...common} d="m8 12 2.5 2.5L16.5 9" /></>}
    {icon === 'cart' && <><path {...common} d="M3 4h2l2.1 10.2a2 2 0 0 0 2 1.6h8.4a2 2 0 0 0 1.9-1.4L21 8H6" /><circle {...common} cx="9.5" cy="19" r="1" /><circle {...common} cx="17.5" cy="19" r="1" /></>}
    {icon === 'category' && <><rect {...common} x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect {...common} x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect {...common} x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect {...common} x="13.5" y="13.5" width="7" height="7" rx="1.5" /></>}
    {icon === 'price' && <><path {...common} d="M20 13 13 20l-9-9V4h7l9 9Z" /><circle {...common} cx="8" cy="8" r="1" /></>}
    {icon === 'tools' && <><path {...common} d="m14.5 6.5 3-3a5 5 0 0 0-6.6 6.6l-7.4 7.4a2.1 2.1 0 0 0 3 3l7.4-7.4a5 5 0 0 0 6.6-6.6l-3 3-3-3Z" /></>}
    {icon === 'popular' && <path {...common} d="m12 3 2.3 5.7L20 11l-5.7 2.3L12 19l-2.3-5.7L4 11l5.7-2.3L12 3Z" />}
  </svg>
}

function Home() {
  const navigate = useNavigate()
  const [featuredProducts, setFeaturedProducts] = useState([])
  const [bestSellingProducts, setBestSellingProducts] = useState([])
  const [recommendationProducts, setRecommendationProducts] = useState([])
  const [recommendationMode, setRecommendationMode] = useState(null)
  const [recommendationInterests, setRecommendationInterests] = useState([])
  const [publicVouchers, setPublicVouchers] = useState([])
  const [copiedVoucherCode, setCopiedVoucherCode] = useState('')
  const [homeCategories, setHomeCategories] = useState(fallbackCategories)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [addingProductId, setAddingProductId] = useState(null)
  const [buyingProductId, setBuyingProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)
  const initialHomeRequestRef = useRef(null)
  const recommendationRequestRef = useRef({ key: '', promise: null, completedKey: '' })
  const previousRecommendationIdentityRef = useRef('')

  useEffect(() => {
    let active = true

    if (!initialHomeRequestRef.current) {
      const products = api.get('/products')
        .then((response) => ({ products: Array.isArray(response.data?.data) ? response.data.data : [] }))
        .catch(() => ({ products: [] }))
      const categories = api.get('/categories')
        .then((response) => ({ categories: Array.isArray(response.data?.data) ? response.data.data : [] }))
        .catch(() => ({ categories: null }))
      const vouchers = api.get('/vouchers/public', { params: { limit: 3 } })
        .then((response) => ({ vouchers: Array.isArray(response.data?.data) ? response.data.data.slice(0, 3) : [] }))
        .catch(() => ({ vouchers: [] }))

      initialHomeRequestRef.current = Promise.all([products, categories, vouchers])
    }

    initialHomeRequestRef.current.then(([productResult, categoryResult, voucherResult]) => {
      if (!active) return

      const products = productResult.products
      setFeaturedProducts([...products]
        .sort((first, second) => Number(second.favorite_count || 0) - Number(first.favorite_count || 0))
        .slice(0, 10))
      setBestSellingProducts([...products]
        .sort((first, second) => Number(second.total_sold || 0) - Number(first.total_sold || 0))
        .slice(0, 10))

      if (categoryResult.categories?.length > 0) {
        setHomeCategories(categoryResult.categories.map((category, index) => [
          category.name,
          category.image_url ? getImageSrc(category.image_url) : getCategoryImage(category, index),
          category.id,
        ]))
      } else if (categoryResult.categories === null) {
        setHomeCategories(fallbackCategories)
      }

      setPublicVouchers(voucherResult.vouchers)
    })

    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    let requestId = 0

    const loadRecommendations = () => {
      const identity = getRecommendationIdentity()
      const identityChanged = previousRecommendationIdentityRef.current !== identity
      if (identityChanged) {
        previousRecommendationIdentityRef.current = identity
        setRecommendationProducts([])
        setRecommendationMode(null)
        setRecommendationInterests([])
      }

      const context = getRecommendationContext()
      const contextKey = JSON.stringify(context)
      const requestKey = JSON.stringify([identity, contextKey])
      const requestCache = recommendationRequestRef.current
      if (requestCache.completedKey === requestKey) return

      let request = requestCache.key === requestKey ? requestCache.promise : null
      if (!request) {
        request = api.get('/recommendations/for-you', { params: { context: contextKey } })
          .then((response) => ({ response, error: null }))
          .catch((error) => ({ response: null, error }))
        requestCache.key = requestKey
        requestCache.promise = request
        request.then(({ error }) => {
          if (requestCache.key !== requestKey) return
          requestCache.promise = null
          requestCache.completedKey = error ? '' : requestKey
          if (error) requestCache.key = ''
        })
      }

      const currentRequestId = ++requestId
      request.then(({ response, error }) => {
        if (!active || currentRequestId !== requestId || identity !== getRecommendationIdentity()) return
        if (error) {
          setRecommendationProducts([])
          setRecommendationMode(null)
          setRecommendationInterests([])
          return
        }

        const data = Array.isArray(response.data?.data) ? response.data.data : []
        const source = response.data?.meta?.source || response.data?.mode
        setRecommendationProducts(data.slice(0, 5))
        setRecommendationMode(source === 'personalized' ? 'personalized' : 'popular')
        setRecommendationInterests(source === 'personalized' && Array.isArray(response.data?.interest_categories)
          ? response.data.interest_categories.slice(0, 10)
          : [])
      })
    }

    loadRecommendations()
    window.addEventListener('authChanged', loadRecommendations)
    window.addEventListener('storage', loadRecommendations)
    window.addEventListener('recommendationsChanged', loadRecommendations)
    window.addEventListener('favoriteChanged', loadRecommendations)
    window.addEventListener('cartChanged', loadRecommendations)
    window.addEventListener('orderPlaced', loadRecommendations)
    window.addEventListener('orderCompleted', loadRecommendations)
    window.addEventListener('focus', loadRecommendations)
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') loadRecommendations() }
    document.addEventListener('visibilitychange', refreshWhenVisible)

    return () => {
      active = false
      requestId += 1
      window.removeEventListener('authChanged', loadRecommendations)
      window.removeEventListener('storage', loadRecommendations)
      window.removeEventListener('recommendationsChanged', loadRecommendations)
      window.removeEventListener('favoriteChanged', loadRecommendations)
      window.removeEventListener('cartChanged', loadRecommendations)
      window.removeEventListener('orderPlaced', loadRecommendations)
      window.removeEventListener('orderCompleted', loadRecommendations)
      window.removeEventListener('focus', loadRecommendations)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [])

  const handleAddToCart = async (product) => {
    setMessage('')
    setError('')

    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }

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
      window.dispatchEvent(new Event('cartChanged'))

      setMessage('Đã thêm sản phẩm vào giỏ hàng.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể thêm sản phẩm vào giỏ hàng.')
    } finally {
      setAddingProductId(null)
    }
  }

  const handleBuyNow = (product) => {
    setMessage('')
    setError('')
    if (!product || Number(product.stock_quantity || 0) < 1) {
      setError('Sản phẩm đã hết hàng.')
      return
    }

    try {
      setBuyingProductId(product.id)
      startBuyNow(product.id, 1, navigate)
    } catch {
      setBuyingProductId(null)
      setError('Không thể chuyển đến thanh toán. Vui lòng thử lại.')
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
        onSuccess: (favorite) => {
          setFeaturedProducts((current) => applyFavoriteChange(current, favorite))
          setRecommendationProducts((current) => applyFavoriteChange(current, favorite))
        },
        onMessage: setMessage,
        onError: setError,
      })
    } finally {
      setFavoritingProductId(null)
    }
  }

  const handleCopyVoucherCode = async (code) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code)
      } else {
        const input = document.createElement('textarea')
        input.value = code
        input.setAttribute('readonly', '')
        input.style.position = 'fixed'
        input.style.opacity = '0'
        document.body.appendChild(input)
        input.select()
        const copied = document.execCommand('copy')
        input.remove()
        if (!copied) throw new Error('copy_failed')
      }
      setCopiedVoucherCode(code)
      window.setTimeout(() => setCopiedVoucherCode((current) => current === code ? '' : current), 1800)
    } catch {
      setCopiedVoucherCode('')
    }
  }

  return (
    <main className="home-redesign">
      <section className="home-hero">
        <div className="home-shell home-hero-grid">
          <div className="home-hero-copy">
            <span className="home-badge">Handmade with love</span>
            <h1>
              Những món len nhỏ,
              <strong> niềm vui thật lớn</strong>
            </h1>
            <p>
              Những sản phẩm len được làm thủ công với màu sắc dịu dàng,
              phù hợp làm quà tặng hoặc đặt riêng theo ý tưởng của bạn.
            </p>
            <div className="home-hero-actions">
              <Link to="/products">Khám phá sản phẩm</Link>
              <Link to="/custom-request">Đặt làm theo yêu cầu</Link>
            </div>
          </div>

          <div className="home-hero-visual">
            <img src={heroImages[0]} alt="Sản phẩm len handmade" width="735" height="791" fetchPriority="high" decoding="async" />
            <div className="home-hero-note">
              <strong>Handmade</strong>
              <span>mềm mại, đáng yêu, làm riêng</span>
            </div>
          </div>
        </div>
      </section>

      <section className="home-categories home-category-strip">
        <div className="home-shell">
          <div className="home-section-head home-category-strip-head">
            <div>
              <span>Danh mục</span>
              <h2>Danh mục nổi bật</h2>
            </div>
            <Link to="/products">Xem tất cả</Link>
          </div>

          <div className="home-category-strip-grid">
            {homeCategories.slice(0, 6).map(([category, image, categoryId]) => (
              <Link
                className="home-category-card-modern"
                to={categoryId ? `/products?category=${categoryId}` : '/products'}
                key={category}
              >
                <span className="home-category-photo">
                  <img src={image} alt={category} width="480" height="480" loading="lazy" decoding="async" />
                </span>
                <span className="home-category-name">{category}</span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {recommendationProducts.length > 0 && recommendationMode && <section className="home-recommendations" aria-labelledby="home-recommendations-title">
        <div className="home-shell">
          <div className="home-section-head split home-recommendations__head">
            <div>
              <h2 id="home-recommendations-title">{recommendationMode === 'personalized' ? 'Gợi ý dành riêng cho bạn' : 'Có thể bạn sẽ thích'}</h2>
              <p>{recommendationMode === 'personalized'
                ? 'Những món len phù hợp với sở thích của bạn.'
                : 'Một vài món len được nhiều khách hàng yêu thích.'}</p>
              {recommendationMode === 'personalized' && recommendationInterests.length > 0 && <div className="home-recommendations__interests" aria-label="Danh mục bạn quan tâm">
                {recommendationInterests.map((category) => <span className="home-recommendations__interest-chip" key={category.category_id}>{category.category_name}</span>)}
              </div>}
            </div>
            <Link className="home-recommendations__explore" to="/products">Khám phá thêm</Link>
          </div>
          <div className="home-product-grid home-recommendations__grid" role="region" aria-label="Danh sách sản phẩm gợi ý">
            {recommendationProducts.slice(0, 5).map((product) => {
              const badge = getProductBadge(product)
              return (
              <article className="home-product-card home-product-card-new" key={product.id}>
                <Link className="home-product-image home-product-image-new" to={`/products/${product.id}`} aria-label={`Xem ${product.name}`}>
                  {product.image_url ? <img src={getImageSrc(product.image_url)} alt={product.name} loading="lazy" /> : <span>Len Handmade</span>}
                  <button className={`home-product-favorite ${product.is_favorited ? 'is-favorited' : ''}`} type="button" disabled={favoritingProductId === product.id} onClick={(event) => handleToggleFavorite(event, product)}>{product.is_favorited ? '♥ Đã thích' : '♡ Yêu thích'}</button>
                  {badge && <span className="home-product-soldout">{badge}</span>}
                </Link>
                <div className="home-product-info home-product-info-new">
                  <small>{product.category_name || 'Len Handmade'}</small>
                  <h3>{product.name}</h3>
                  <p className="home-recommendations__reason"><span><RecommendationReasonIcon reasonCode={product.reason_code} /></span>{product.reason || 'Sản phẩm được cửa hàng giới thiệu'}</p>
                  <div className="home-product-price-row">
                    <strong>{formatCurrency(product.price)}</strong>
                    <span>{getProductRatingText(product)}</span>
                  </div>
                  <div className="home-product-action-row">
                    <button className="home-cart-button" type="button" disabled={addingProductId === product.id || Number(product.stock_quantity || 0) < 1} onClick={() => handleAddToCart(product)}>
                      {addingProductId === product.id ? 'Đang thêm…' : 'Thêm giỏ'}
                    </button>
                    <button className="home-buy-button" type="button" disabled={addingProductId === product.id || buyingProductId === product.id || Number(product.stock_quantity || 0) < 1} onClick={() => handleBuyNow(product)}>
                      {buyingProductId === product.id ? 'Đang chuyển…' : 'Mua ngay'}
                    </button>
                  </div>
                </div>
              </article>
              )
            })}
          </div>
        </div>
      </section>}

      <section className="home-products">
        <div className="home-shell">
          <div className="home-section-head split">
            <div>
              <span>Sản phẩm nổi bật theo lượt bán</span>
              <h2>Top 10 sản phẩm theo lượt bán</h2>
            </div>
            <Link to="/products">Xem toàn bộ</Link>
          </div>

          <div className="home-product-area">
            {message && <div className="alert alert-success">{message}</div>}
            {error && <div className="alert alert-danger">{error}</div>}

            <div className="home-product-grid">
              {bestSellingProducts.length > 0 ? bestSellingProducts.map((product) => {
                const badge = getProductBadge(product)

                return (
                <article className="home-product-card home-product-card-new" key={product.id}>
                  <Link className="home-product-image home-product-image-new" to={`/products/${product.id}`}>
                    {product.image_url ? (
                      <img src={getImageSrc(product.image_url)} alt={product.name} width="480" height="480" loading="lazy" decoding="async" />
                    ) : (
                      <span>Len Handmade</span>
                    )}
                    <button className={`home-product-favorite ${product.is_favorited ? 'is-favorited' : ''}`} type="button" disabled={favoritingProductId === product.id} onClick={(event) => handleToggleFavorite(event, product)}>{product.is_favorited ? '♥ Đã thích' : '♡ Yêu thích'}</button>
                    {badge && <span className="home-product-soldout">{badge}</span>}
                  </Link>
                  <div className="home-product-info home-product-info-new">
                    <small>{product.category_name || 'Len Handmade'}</small>
                    <h3>{product.name}</h3>
                    <div className="home-product-price-row">
                      <strong>{formatCurrency(product.price)}</strong>
                      <span>{getProductRatingText(product)}</span>
                    </div>
                    <div className="home-product-action-row">
                      <button
                        className="home-cart-button"
                        aria-label={`Thêm ${product.name} vào giỏ hàng`}
                        type="button"
                        disabled={addingProductId === product.id || product.stock_quantity < 1}
                        onClick={() => handleAddToCart(product)}
                      >
                        {addingProductId === product.id ? 'Đang thêm' : 'Thêm giỏ'}
                      </button>
                      <button
                        className="home-buy-button"
                        type="button"
                        disabled={addingProductId === product.id || buyingProductId === product.id || product.stock_quantity < 1}
                        onClick={() => handleBuyNow(product)}
                      >
                        {buyingProductId === product.id ? 'Đang chuyển…' : 'Mua ngay'}
                      </button>
                    </div>
                  </div>
                </article>
                )
              }) : <p className="home-sales-empty">Sản phẩm đã giao hoặc hoàn thành sẽ được xếp hạng tại đây.</p>}
            </div>
          </div>
        </div>
      </section>

      {publicVouchers.length > 0 && <section className="home-voucher-section" aria-labelledby="home-voucher-title">
        <div className="home-shell">
          <div className="home-section-head split home-voucher-heading">
            <div><span>Ưu đãi mới nhất</span><h2 id="home-voucher-title">Ưu đãi dành cho bạn</h2></div>
            <Link to="/offers">Xem tất cả ưu đãi</Link>
          </div>
          <div className={`home-voucher-grid ${publicVouchers.length === 1 ? 'is-single' : ''}`}>
            {publicVouchers.map((voucher) => (
              <article className={`home-voucher-card home-voucher-card--${voucher.discount_type}`} key={voucher.code}>
                <div className="home-voucher-card__top">
                  <div className="home-voucher-card__program">
                    <span className="home-voucher-card__icon"><VoucherTypeIcon type={voucher.discount_type} /></span>
                    <span>{getVoucherProgramLabel(voucher.discount_type)}</span>
                  </div>
                  <strong className="home-voucher-card__amount">{formatVoucherOffer(voucher)}</strong>
                  <p>{voucher.discount_type === 'free_shipping' ? 'Ưu đãi phí giao hàng cho đơn hàng của bạn.' : 'Áp dụng theo điều kiện của chương trình.'}</p>
                </div>

                <span className="home-voucher-card__perforation" aria-hidden="true" />

                <div className="home-voucher-card__details">
                  <div className="home-voucher-card__conditions">
                    <span><small>Đơn tối thiểu</small><strong>{formatVoucherVnd(voucher.min_order_amount)}</strong></span>
                    {Number(voucher.max_discount_amount) > 0 && <span><small>{voucher.discount_type === 'free_shipping' ? 'Phí ship tối đa' : 'Giảm tối đa'}</small><strong>{formatVoucherVnd(voucher.max_discount_amount)}</strong></span>}
                    {voucher.expires_at && <span className="home-voucher-card__expiry"><small>Hạn dùng đến</small><strong>{formatVoucherExpiry(voucher.expires_at)}</strong></span>}
                  </div>
                  <div className="home-voucher-card__code-row">
                    <span>Mã ưu đãi</span>
                    <code>{voucher.code}</code>
                  </div>
                  <div className="home-voucher-card__actions">
                    <button type="button" onClick={() => handleCopyVoucherCode(voucher.code)} aria-label={`Sao chép mã ${voucher.code}`}>
                      {copiedVoucherCode === voucher.code ? 'Đã sao chép' : 'Sao chép mã'}
                    </button>
                    <Link to="/products">Dùng ngay <span aria-hidden="true">↗</span></Link>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>}

      <section className="home-custom-order-spotlight">
        <div className="home-shell">
          <div className="home-custom-order-panel">
            <div className="home-custom-order-copy">
              <h2>Ý tưởng của bạn, đôi tay của chúng mình.</h2>
              <p>Tự chọn kiểu dáng, màu sắc và những chi tiết mang dấu ấn riêng của bạn.</p>
              <ul className="home-custom-order-features" aria-label="Điểm nổi bật khi đặt riêng">
                <li><span aria-hidden="true">✓</span>Thiết kế riêng</li>
                <li><span aria-hidden="true">✓</span>Báo giá trước</li>
                <li><span aria-hidden="true">✓</span>Làm theo yêu cầu</li>
              </ul>
              <Link to="/custom-request">Đặt làm riêng <span aria-hidden="true">→</span></Link>
            </div>

            <div className="home-custom-order-visual">
              <img src={heroImages[0]} alt="Sản phẩm len được làm thủ công theo yêu cầu" width="735" height="791" loading="lazy" decoding="async" />
            </div>
          </div>
        </div>
      </section>

      <section className="home-new-products home-occasion-section">
        <div className="home-shell">
          <div className="home-section-head split home-new-products-head home-occasion-head">
            <div>
              <span>Gợi ý quà tặng</span>
              <h2>Chọn món handmade theo từng dịp</h2>
            </div>
            <Link to="/products">Xem sản phẩm</Link>
          </div>

          <div className="home-occasion-grid">
            {occasionGuides.map((guide) => (
              <Link
                className="home-occasion-card"
                key={guide.title}
                to={guide.search ? `${guide.to}?search=${encodeURIComponent(guide.search)}` : guide.to}
              >
                <span className="home-occasion-image">
                  <img src={guide.image} alt={guide.title} width="736" height="1026" loading="lazy" decoding="async" />
                  <small>{guide.tag}</small>
                </span>
                <span className="home-occasion-copy">
                  <strong>{guide.title}</strong>
                  <em>{guide.description}</em>
                  <span>{guide.action} <span aria-hidden="true">→</span></span>
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>
      <section className="home-process home-process-stages">
        <div className="home-shell">
          <div className="home-section-head compact home-process-stage-head">
            <span>Đặt handmade thật dễ dàng</span>
            <h2>Từ ý tưởng của bạn đến món đồ hoàn thiện</h2>
          </div>
          <div className="home-stage-grid">
            {[0, 1, 2].map((stageIndex) => {
              const stageSteps = processSteps.slice(stageIndex * 2, stageIndex * 2 + 2)
              const stageTitle = stageSteps[0][3]

              return (
                <article className="home-stage-card" key={stageTitle}>
                  <div className="home-stage-title">
                    <strong>{String(stageIndex + 1).padStart(2, '0')}</strong>
                    <span>{stageTitle}</span>
                  </div>
                  <div className="home-stage-steps">
                    {stageSteps.map(([number, title, description]) => (
                      <div className="home-stage-step" key={number}>
                        <small>{number}</small>
                        <div>
                          <strong>{title}</strong>
                          <p>{description}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </article>
              )
            })}
          </div>
        </div>
      </section>

      <section className="home-why home-why-band">
        <div className="home-shell">
          <div className="home-section-head compact home-why-head">
            <span>Vì sao chọn chúng mình?</span>
            <h2>Mỗi sản phẩm đều được chăm chút từ những điều nhỏ nhất</h2>
          </div>
          <div className="home-why-grid">
            {trustReasons.map(([icon, title, description]) => (
              <article key={title}>
                <span className={`home-why-icon ${icon}`} aria-hidden="true">
                  <span className="home-why-symbol">{trustIconLabels[icon]}</span>
                </span>
                <strong>{title}</strong>
                <small>{description}</small>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="home-reviews home-reviews-stories">
        <div className="home-shell">
          <div className="home-section-head compact home-review-head">
            <span>Khách hàng nói gì về chúng mình?</span>
            <h2>Những lời nhắn nhỏ sau khi món len được trao tay</h2>
          </div>

          <div className="home-review-grid">
            {customerReviews.map(([name, content]) => (
              <article className="home-review-card" key={name}>
                <div className="home-review-kicker">Lời chia sẻ</div>
                <p>“{content}”</p>
                <div className="home-review-author">
                  <span>{name.charAt(0)}</span>
                  <strong>{name}</strong>
                </div>
              </article>
            ))}
          </div>

          <div className="home-gallery-head">
            <span></span>
            <strong>Một chút xinh xắn từ Len Nhà Mình</strong>
            <span></span>
          </div>

          <div className="home-customer-gallery home-customer-gallery-masonry">
            {(featuredProducts.length > 0 ? featuredProducts.slice(0, 5) : heroImages).map((item, index) => {
              const image = typeof item === 'string' ? item : item.image_url ? getImageSrc(item.image_url) : heroImages[index % heroImages.length]
              const name = typeof item === 'string' ? `Ảnh sản phẩm ${index + 1}` : item.name

              return (
                <Link className={`gallery-item item-${index + 1}`} to={typeof item === 'string' ? '/products' : `/products/${item.id}`} key={`${name}-${index}`}>
                  <img src={image} alt={name} width="480" height="480" loading="lazy" decoding="async" />
                </Link>
              )
            })}
          </div>
        </div>
      </section>


    </main>
  )
}

export default Home















