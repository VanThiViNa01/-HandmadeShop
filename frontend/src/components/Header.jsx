import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import api from '../services/api'
import { buildProductSearchUrl } from '../utils/productSearch'
import { recordRecommendationSearch } from '../utils/recommendationContext'
import NotificationBell from './NotificationBell'
import AccountMenu from './AccountMenu'
import './Header.css'

const navItems = [
  { path: '/', label: 'Trang chủ' },
  { path: '/products', label: 'Sản phẩm' },
  { path: '/custom-request', label: 'Đặt riêng' },
  { path: '/orders', label: 'Đơn hàng' },
  { path: '/my-custom-requests', label: 'Yêu cầu của tôi' },
  { path: '/favorites', label: 'Yêu thích', authOnly: true },
  { path: '/about', label: 'Giới thiệu' },
]

const getSavedUser = () => {
  try {
    const savedUser = localStorage.getItem('user')
    return savedUser ? JSON.parse(savedUser) : null
  } catch {
    localStorage.removeItem('user')
    return null
  }
}

function Header() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState(getSavedUser)
  const [cartCount, setCartCount] = useState(0)
  const [productSearch, setProductSearch] = useState('')
  const cartRequestRef = useRef({ token: null, promise: null })

  useEffect(() => {
    const syncUser = () => setCurrentUser(getSavedUser())

    window.addEventListener('storage', syncUser)
    window.addEventListener('authChanged', syncUser)

    return () => {
      window.removeEventListener('storage', syncUser)
      window.removeEventListener('authChanged', syncUser)
    }
  }, [])

  useEffect(() => {
    const fetchCartCount = async ({ force = false } = {}) => {
      const token = localStorage.getItem('token')
      if (!token) {
        setCartCount(0)
        cartRequestRef.current = { token: null, promise: null }
        return
      }

      const inFlight = cartRequestRef.current
      if (inFlight.token === token && inFlight.promise) {
        if (!force) return inFlight.promise
        await inFlight.promise
        if (localStorage.getItem('token') === token) return fetchCartCount()
        return
      }

      const request = api.get('/cart')
        .then((response) => {
          if (localStorage.getItem('token') === token) {
            setCartCount(response.data.data?.total_quantity || 0)
          }
        })
        .catch(() => {
          if (localStorage.getItem('token') === token) setCartCount(0)
        })
        .finally(() => {
          if (cartRequestRef.current.promise === request) {
            cartRequestRef.current = { token, promise: null }
          }
        })

      cartRequestRef.current = { token, promise: request }
      return request
    }

    const refreshCartCount = () => fetchCartCount({ force: true })

    fetchCartCount()
    window.addEventListener('cartChanged', refreshCartCount)
    window.addEventListener('authChanged', fetchCartCount)

    return () => {
      window.removeEventListener('cartChanged', refreshCartCount)
      window.removeEventListener('authChanged', fetchCartCount)
    }
  }, [])

  const handleLogout = () => {
    localStorage.removeItem('token')
    localStorage.removeItem('user')
    setCurrentUser(null)
    setCartCount(0)
    window.dispatchEvent(new Event('authChanged'))
    navigate('/')
  }

  const handleProductSearch = (event) => {
    event.preventDefault()
    recordRecommendationSearch(productSearch, { notify: false })
    navigate(buildProductSearchUrl(productSearch))
  }

  return (
    <header className="fresh-header">
      <div className="fresh-header-inner">
        <Link className="fresh-brand fresh-brand--image" to="/" aria-label="Len Nhà Mình - Trang chủ">
          <img className="fresh-brand-logo" src="/images/logo-len-nha-minh.webp" alt="Len Nhà Mình · Handmade with love" width="2172" height="724" />
        </Link>

        <nav className="fresh-nav" aria-label="Menu chính">
          {navItems.filter((item) => !item.authOnly || currentUser).map((item) => (
            item.isAnchor ? (
              <a className="fresh-nav-link" href={item.path} key={item.path}>
                {item.label}
              </a>
            ) : (
              <NavLink
                className={({ isActive }) =>
                  isActive ? 'fresh-nav-link active' : 'fresh-nav-link'
                }
                to={item.path}
                key={item.path}
              >
                {item.label}
              </NavLink>
            )
          ))}
        </nav>

        <div className="fresh-actions">
          <form
            className="fresh-search"
            role="search"
            onSubmit={handleProductSearch}
          >
            <input
              type="search"
              placeholder="Tìm sản phẩm..."
              value={productSearch}
              onChange={(event) => setProductSearch(event.target.value)}
            />
            <button type="submit" aria-label="Tìm kiếm">⌕</button>
          </form>

          {currentUser ? (
            currentUser.role === 'admin' ? (
            <div className="fresh-user">
              <NotificationBell key={currentUser.id} user={currentUser} />
              <span>{currentUser.full_name}</span>
              {currentUser.role === 'admin' && (
                <Link className="fresh-admin-entry" to="/admin/products">
                  Quản trị
                </Link>
              )}
              <button type="button" onClick={handleLogout}>Đăng xuất</button>
            </div>
            ) : (
              <div className="fresh-user fresh-account-user">
                <NotificationBell key={currentUser.id} user={currentUser} />
                <AccountMenu user={currentUser} onLogout={handleLogout} />
              </div>
            )
          ) : (
            <Link className="fresh-login" to="/login">Đăng nhập</Link>
          )}

          <Link className="fresh-cart" to="/cart" aria-label="Giỏ hàng">
            Giỏ <span>{cartCount}</span>
          </Link>
        </div>
      </div>
    </header>
  )
}

export default Header


