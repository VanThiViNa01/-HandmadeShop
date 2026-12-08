import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import api from '../services/api'
import './AuthBrand.css'

function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const buyNowIntent = location.state?.buyNowIntent
  const requestedReturnPath = location.state?.from
  const returnPath = typeof requestedReturnPath === 'string'
    && requestedReturnPath.startsWith('/')
    && !requestedReturnPath.startsWith('//')
    ? requestedReturnPath
    : null
  const [formData, setFormData] = useState({
    email: '',
    password: '',
  })
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isCheckingSession, setIsCheckingSession] = useState(true)

  useEffect(() => {
    const redirectAuthenticatedUser = async () => {
      const token = localStorage.getItem('token')

      if (!token) {
        setIsCheckingSession(false)
        return
      }

      try {
        const response = await api.get('/auth/me')
        const currentUser = response.data.user || response.data.data || response.data

        localStorage.setItem('user', JSON.stringify(currentUser))

        if (buyNowIntent) {
          navigate('/checkout', { replace: true, state: { buyNowIntent } })
        } else if (currentUser?.role === 'admin') {
          navigate('/admin', { replace: true })
        } else {
          navigate(returnPath || '/', { replace: true })
        }
      } catch {
        localStorage.removeItem('token')
        localStorage.removeItem('user')
        window.dispatchEvent(new Event('authChanged'))
        setIsCheckingSession(false)
      }
    }

    redirectAuthenticatedUser()
  }, [buyNowIntent, navigate, returnPath])

  const handleChange = (event) => {
    const { name, value } = event.target
    setFormData((current) => ({
      ...current,
      [name]: value,
    }))
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setError('')

    if (!formData.email.trim() || !formData.password.trim()) {
      setError('Vui lòng nhập email và mật khẩu.')
      return
    }

    try {
      setIsSubmitting(true)

      const response = await api.post('/auth/login', {
        email: formData.email.trim(),
        password: formData.password,
      })

      localStorage.setItem('token', response.data.token)
      localStorage.setItem('user', JSON.stringify(response.data.user))
      window.dispatchEvent(new Event('authChanged'))

      if (buyNowIntent) {
        navigate('/checkout', { replace: true, state: { buyNowIntent } })
      } else if (response.data.user?.role === 'admin') {
        navigate('/admin', { replace: true })
      } else {
        navigate(returnPath || '/', { replace: true })
      }
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          'Không thể đăng nhập. Vui lòng thử lại.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  if (isCheckingSession) {
    return (
      <section className="auth-page auth-redesign-page auth-login-page">
        <div className="container auth-redesign-container">
          <div className="auth-redesign-shell">
            <AuthBrandPanel />
            <main className="auth-redesign-content auth-loading-content">
              <div className="alert alert-light mb-0">Đang kiểm tra phiên đăng nhập...</div>
            </main>
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="auth-page auth-redesign-page auth-login-page">
      <div className="container auth-redesign-container">
        <div className="auth-redesign-shell">
          <AuthBrandPanel />
          <main className="auth-redesign-content">
            <div className="auth-intro">
              <span className="section-eyebrow">Chào mừng trở lại</span>
              <h1>Đăng nhập</h1>
              <p>Đăng nhập để theo dõi đơn hàng và yêu cầu handmade của bạn.</p>
            </div>

            <form className="auth-form" onSubmit={handleSubmit}>
              {error && <div className="alert alert-danger">{error}</div>}

              <div className="mb-3">
                <label className="form-label" htmlFor="login-email">
                  Email
                </label>
                <input
                  className="form-control"
                  id="login-email"
                  name="email"
                  type="email"
                  value={formData.email}
                  onChange={handleChange}
                  placeholder="email@example.com"
                />
              </div>

              <div className="mb-4">
                <label className="form-label" htmlFor="login-password">
                  Mật khẩu
                </label>
                <input
                  className="form-control"
                  id="login-password"
                  name="password"
                  type="password"
                  value={formData.password}
                  onChange={handleChange}
                  placeholder="Nhập mật khẩu"
                />
                <div className="text-end mt-2">
                  <Link to="/forgot-password">Quên mật khẩu?</Link>
                </div>
              </div>

              <button className="btn btn-primary-custom w-100" type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
              </button>

              <p className="auth-switch">
                Chưa có tài khoản? <Link to="/register">Đăng ký</Link>
              </p>
            </form>
          </main>
        </div>
      </div>
    </section>
  )
}

function AuthBrandPanel() {
  return (
    <aside className="auth-redesign-aside">
      <Link className="auth-brand" to="/" aria-label="Len Nhà Mình — về trang chủ">
        <img src="/images/logo-len-nha-minh.webp" alt="Len Nhà Mình · Handmade With Love" width="2172" height="724" />
      </Link>
      <div className="auth-aside-copy">
        <span>HANDMADE WITH LOVE</span>
        <h2>Mỗi món len đều có một câu chuyện riêng.</h2>
        <p>Đăng nhập để tiếp tục hành trình cùng những món đồ được làm riêng cho bạn.</p>
      </div>
      <div className="auth-aside-signature">Len Nhà Mình <span>·</span> Handmade with love</div>
    </aside>
  )
}

export default Login
