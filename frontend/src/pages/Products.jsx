import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'
import { getProductSearchScore } from '../utils/productSearch'
import { recordRecommendationInteraction, recordRecommendationSearch } from '../utils/recommendationContext'
import './Products.css'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'

const fallbackCategoryImages = [
  '/images/home-hero-len.webp',
  'https://images.unsplash.com/photo-1676097880772-63b75f95c1c0?auto=format&fit=crop&w=700&q=85',
  'https://images.unsplash.com/photo-1618354691373-d851c5c3a990?auto=format&fit=crop&w=700&q=85',
  'https://i.etsystatic.com/56004773/r/il/2788dc/6483994068/il_1080xN.6483994068_ljqi.jpg',
  'https://images.unsplash.com/photo-1606722590583-6951b5ea92ad?auto=format&fit=crop&w=700&q=85',
]

const priceRanges = [
  { label: 'Dưới 100.000đ', value: 'under-100', test: (price) => price < 100000 },
  { label: '100.000đ - 200.000đ', value: '100-200', test: (price) => price >= 100000 && price <= 200000 },
  { label: 'Trên 200.000đ', value: 'over-200', test: (price) => price > 200000 },
]

const colorOptions = [
  { label: 'Hồng', value: 'hồng', aliases: ['hồng', 'pink', 'pastel'], color: '#eab6c2' },
  { label: 'Kem', value: 'kem', aliases: ['kem', 'trắng', 'be', 'cream'], color: '#f7f0df' },
  { label: 'Xanh', value: 'xanh', aliases: ['xanh', 'green', 'blue'], color: '#8fb59b' },
  { label: 'Nâu', value: 'nâu', aliases: ['nâu', 'brown'], color: '#a97956' },
  { label: 'Tím', value: 'tím', aliases: ['tím', 'purple'], color: '#b49ad5' },
  { label: 'Vàng', value: 'vàng', aliases: ['vàng', 'yellow'], color: '#e7c86a' },
]

const vibeOptions = [
  { label: 'Dễ thương', value: 'cute', image: fallbackCategoryImages[0], keywords: ['thú', 'gấu', 'mèo', 'móc khóa', 'cute', 'dễ thương'] },
  { label: 'Tối giản', value: 'minimal', image: fallbackCategoryImages[4], keywords: ['trắng', 'kem', 'tối giản', 'đơn giản', 'basic'] },
  { label: 'Pastel', value: 'pastel', image: fallbackCategoryImages[1], keywords: ['pastel', 'hồng', 'kem', 'xanh', 'hoa'] },
  { label: 'Vintage', value: 'vintage', image: fallbackCategoryImages[3], keywords: ['nâu', 'vintage', 'túi', 'trang trí', 'hoa'] },
]

const sortOptions = [
  { label: 'Liên quan nhất', value: 'relevance' },
  { label: 'Mới nhất', value: 'newest' },
  { label: 'Bán chạy', value: 'popular' },
  { label: 'Giá thấp → cao', value: 'price-asc' },
  { label: 'Giá cao → thấp', value: 'price-desc' },
]

const pageSize = 12

function Products() {
  const navigate = useNavigate()
  const [products, setProducts] = useState([])
  const [categories, setCategories] = useState([])
  const [priceRange, setPriceRange] = useState('')
  const [colorFilter, setColorFilter] = useState('')
  const [vibeFilter, setVibeFilter] = useState('')
  const [inStockOnly, setInStockOnly] = useState(false)
  const [sortBy, setSortBy] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [searchParams, setSearchParams] = useSearchParams()
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [addingProductId, setAddingProductId] = useState(null)
  const [favoritingProductId, setFavoritingProductId] = useState(null)

  const category = searchParams.get('category') || ''
  const keyword = searchParams.get('search') || ''

  useEffect(() => {
    const fetchProducts = async () => {
      try {
        const [productResponse, categoryResponse] = await Promise.all([
          api.get('/products'),
          api.get('/categories'),
        ])

        setProducts(productResponse.data.data || [])
        setCategories(categoryResponse.data.data || [])
      } catch (requestError) {
        setError(requestError.response?.data?.message || 'Không thể tải danh sách sản phẩm.')
      } finally {
        setIsLoading(false)
      }
    }

    fetchProducts()
  }, [])

  useEffect(() => {
    setCurrentPage(1)
  }, [category, keyword, priceRange, colorFilter, vibeFilter, inStockOnly, sortBy])

  const updateCategory = (value) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (value) next.set('category', value)
      else next.delete('category')
      return next
    })
  }

  const resetFilters = () => {
    setPriceRange('')
    setColorFilter('')
    setVibeFilter('')
    setInStockOnly(false)
    setSortBy('')
    setSearchParams({})
  }

  const getCategoryImage = (item, index) => {
    if (item.image_url) return getImageSrc(item.image_url)
    return fallbackCategoryImages[index % fallbackCategoryImages.length]
  }

  const handleAddToCart = async (product, redirectToCart = false) => {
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

      if (redirectToCart) {
        navigate('/cart')
        return
      }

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
        onSuccess: (favorite) => setProducts((current) => applyFavoriteChange(current, favorite)),
        onMessage: setMessage,
        onError: setError,
      })
    } finally {
      setFavoritingProductId(null)
    }
  }

  const filteredProducts = useMemo(() => {
    const selectedRange = priceRanges.find((range) => range.value === priceRange)
    const selectedColor = colorOptions.find((option) => option.value === colorFilter)
    const selectedVibe = vibeOptions.find((option) => option.value === vibeFilter)
    const searchScores = new Map(products.map((product) => [Number(product.id), getProductSearchScore(product, keyword)]))

    const filtered = products.filter((product) => {
      const searchableText = `${product.name || ''} ${product.description || ''} ${product.category_name || ''}`.toLowerCase()
      const price = Number(product.price || 0)
      const matchesKeyword = !keyword.trim() || searchScores.get(Number(product.id)) > 0
      const matchesCategory = !category || String(product.category_id) === category
      const matchesPrice = !selectedRange || selectedRange.test(price)
      const matchesColor = !selectedColor || selectedColor.aliases.some((alias) => searchableText.includes(alias))
      const matchesVibe = !selectedVibe || selectedVibe.keywords.some((word) => searchableText.includes(word))
      const matchesStock = !inStockOnly || Number(product.stock_quantity || 0) > 0

      return matchesKeyword && matchesCategory && matchesPrice && matchesColor && matchesVibe && matchesStock
    })

    const activeSortBy = sortBy || (keyword.trim() ? 'relevance' : 'newest')
    return filtered.sort((first, second) => {
      if (activeSortBy === 'relevance') {
        return searchScores.get(Number(second.id)) - searchScores.get(Number(first.id))
          || new Date(second.created_at || 0) - new Date(first.created_at || 0)
          || Number(second.total_sold || 0) - Number(first.total_sold || 0)
          || Number(second.favorite_count || 0) - Number(first.favorite_count || 0)
          || Number(first.id) - Number(second.id)
      }
      if (activeSortBy === 'price-asc') return Number(first.price || 0) - Number(second.price || 0)
      if (activeSortBy === 'price-desc') return Number(second.price || 0) - Number(first.price || 0)
      if (activeSortBy === 'popular') return Number(second.total_sold || 0) - Number(first.total_sold || 0)
      return new Date(second.created_at || 0) - new Date(first.created_at || 0)
    })
  }, [products, category, keyword, priceRange, colorFilter, vibeFilter, inStockOnly, sortBy])

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / pageSize))
  const visibleProducts = filteredProducts.slice((currentPage - 1) * pageSize, currentPage * pageSize)

  return (
    <section className="catalog-page catalog-redesign-page products-listing-page">
      <div className="container catalog-container">
        <nav className="catalog-breadcrumb" aria-label="breadcrumb">
          <Link to="/">Trang chủ</Link>
          <span>/</span>
          <strong>Sản phẩm</strong>
        </nav>

        <header className="catalog-heading catalog-hero-heading products-listing-hero">
          <span className="section-eyebrow">Sản phẩm Handmade</span>
          <h1>Những món đồ nhỏ xinh được làm bằng sự tỉ mỉ</h1>
          <p>Sản phẩm len có sẵn, dễ thương và phù hợp để làm quà tặng hoặc sử dụng hằng ngày.</p>
          <strong>{products.length} sản phẩm</strong>
        </header>

        <section className="catalog-quick-categories products-listing-categories" aria-label="Khám phá theo danh mục">
          <div className="catalog-mini-heading products-category-heading">
            <span>Khám phá theo danh mục</span>
            <small>Chọn nhanh loại sản phẩm bạn muốn xem</small>
          </div>
          <div className="catalog-category-card-row products-category-row">
            {categories.map((item, index) => (
              <Link
                className={`products-category-card${category === String(item.id) ? ' active' : ''}`}
                key={item.id}
                to={`/products?${new URLSearchParams({ ...(keyword ? { search: keyword } : {}), category: String(item.id) })}`}
              >
                <img src={getCategoryImage(item, index)} alt={item.name} width="480" height="480" loading="lazy" decoding="async" />
                <strong>{item.name}</strong>
              </Link>
            ))}
          </div>
        </section>

        <div className="catalog-search-sort">
          <input
            className="form-control"
            type="search"
            placeholder="Tìm sản phẩm len..."
            value={keyword}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                recordRecommendationSearch(keyword, { notify: false })
              }
            }}
            onChange={(event) => {
              const value = event.target.value
              setSearchParams((current) => {
                const next = new URLSearchParams(current)
                if (value.trim()) next.set('search', value)
                else next.delete('search')
                return next
              }, { replace: true })
            }}
          />
          <select className="form-select" value={sortBy || (keyword.trim() ? 'relevance' : 'newest')} onChange={(event) => setSortBy(event.target.value)}>
            {sortOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>

        {message && <div className="alert alert-success">{message}</div>}
        {isLoading && <div className="alert alert-light">Đang tải sản phẩm...</div>}
        {error && <div className="alert alert-danger">{error}</div>}

        <div className="catalog-shop-layout">
          <aside className="catalog-filter-panel">
            <div className="catalog-filter-title">
              <strong>Bộ lọc</strong>
              <button type="button" onClick={resetFilters}>Xóa bộ lọc</button>
            </div>

            <div className="catalog-filter-group">
              <span>Danh mục</span>
              <label><input checked={!category} name="category-filter" type="radio" onChange={() => updateCategory('')} />Tất cả</label>
              {categories.map((item) => (
                <label key={item.id}>
                  <input checked={category === String(item.id)} name="category-filter" type="radio" onChange={() => updateCategory(String(item.id))} />
                  {item.name}
                </label>
              ))}
            </div>

            <div className="catalog-filter-group">
              <span>Khoảng giá</span>
              <label><input checked={!priceRange} name="price-filter" type="radio" onChange={() => setPriceRange('')} />Tất cả mức giá</label>
              {priceRanges.map((range) => (
                <label key={range.value}>
                  <input checked={priceRange === range.value} name="price-filter" type="radio" onChange={() => setPriceRange(range.value)} />
                  {range.label}
                </label>
              ))}
            </div>

            <div className="catalog-filter-group">
              <span>Màu sắc</span>
              <div className="catalog-color-filter">
                {colorOptions.map((option) => (
                  <button aria-label={option.label} className={colorFilter === option.value ? 'active' : ''} key={option.value} style={{ backgroundColor: option.color }} type="button" onClick={() => setColorFilter(colorFilter === option.value ? '' : option.value)} />
                ))}
              </div>
            </div>

            <div className="catalog-filter-group">
              <span>Tình trạng</span>
              <label><input checked={inStockOnly} type="checkbox" onChange={(event) => setInStockOnly(event.target.checked)} />Chỉ hiện sản phẩm còn hàng</label>
            </div>
          </aside>

          <div className="catalog-products-area">
            <div className="catalog-result-head">
              <h2>Sản phẩm</h2>
              <span>{filteredProducts.length} kết quả</span>
            </div>

            {!isLoading && !error && filteredProducts.length === 0 && (
              <div className="empty-state">
                {keyword.trim()
                  ? `Không tìm thấy sản phẩm phù hợp với “${keyword.trim()}”.`
                  : 'Chưa có sản phẩm phù hợp với bộ lọc.'}
              </div>
            )}

            <div className="catalog-grid catalog-hover-grid">
              {visibleProducts.map((product, productIndex) => {
                const badge = getProductBadge(product)

                return (
                <article className="catalog-hover-card" key={product.id}>
                  <Link className="catalog-hover-image" to={`/products/${product.id}`}>
                    {product.image_url ? <img src={getImageSrc(product.image_url)} alt={product.name} width="480" height="480" loading={productIndex < 4 ? 'eager' : 'lazy'} fetchPriority={productIndex === 0 ? 'high' : 'auto'} decoding="async" /> : <span>Len Handmade</span>}
                    <button aria-label={product.is_favorited ? 'Bỏ yêu thích' : 'Yêu thích'} className={`catalog-heart ${product.is_favorited ? 'is-favorited' : ''}`} type="button" disabled={favoritingProductId === product.id} onClick={(event) => handleToggleFavorite(event, product)}>{product.is_favorited ? '♥' : '♡'}</button>
                    {badge && <small>{badge}</small>}
                    <div className="catalog-hover-actions">
                      <span>Xem chi tiết</span>
                      <button type="button" disabled={addingProductId === product.id || product.stock_quantity < 1} onClick={(event) => { event.preventDefault(); handleAddToCart(product) }}>+ Thêm giỏ hàng</button>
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

            {totalPages > 1 && (
              <div className="catalog-pagination">
                <button type="button" disabled={currentPage === 1} onClick={() => setCurrentPage((page) => page - 1)}>‹</button>
                {Array.from({ length: totalPages }, (_, index) => index + 1).map((page) => (
                  <button className={page === currentPage ? 'active' : ''} key={page} type="button" onClick={() => setCurrentPage(page)}>{page}</button>
                ))}
                <button type="button" disabled={currentPage === totalPages} onClick={() => setCurrentPage((page) => page + 1)}>›</button>
              </div>
            )}
          </div>
        </div>

      </div>
    </section>
  )
}

export default Products







