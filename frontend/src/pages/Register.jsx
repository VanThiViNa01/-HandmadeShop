import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import './AuthBrand.css'

const initialForm = {
  full_name: '',
  email: '',
  password: '',
  phone: '',
}

function Register() {
  const navigate = useNavigate()
  const [formData, setFormData] = useState(initialForm)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  const handleChange = (event) => {
    const { name, value } = event.target
    setFormData((current) => ({
      ...current,
      [name]: value,
    }))
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setMessage('')
    setError('')

    if (!formData.full_name.trim() || !formData.email.trim() || !formData.password.trim()) {
      setError('Vui lòng nhập đầy đủ họ tên, email và mật khẩu.')
      return
    }

    try {
      setIsSubmitting(true)

      const response = await api.post('/auth/register', {
        full_name: formData.full_name.trim(),
        email: formData.email.trim(),
        password: formData.password,
        phone: formData.phone.trim(),
      })

      setMessage(response.data.message || 'Đăng ký tài khoản thành công.')
      setFormData(initialForm)

      window.setTimeout(() => {
        navigate('/login')
      }, 900)
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          'Không thể đăng ký tài khoản. Vui lòng thử lại.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <section className="auth-page auth-redesign-page auth-register-page">
      <div className="container auth-redesign-container">
        <div className="auth-redesign-shell auth-register-shell">
          <aside className="auth-redesign-aside">
            <Link className="auth-brand" to="/" aria-label="Len Nhà Mình — về trang chủ">
              <img src="/images/logo-len-nha-minh.webp" alt="Len Nhà Mình · Handmade With Love" width="2172" height="724" />
            </Link>
            <div className="auth-aside-copy">
              <span>GÓC NHỎ CỦA BẠN</span>
              <h2>Lưu lại những điều bạn yêu thích.</h2>
              <p>Tạo tài khoản để theo dõi đơn hàng và gửi ý tưởng handmade của riêng mình.</p>
            </div>
            <div className="auth-aside-signature">Len Nhà Mình <span>·</span> Handmade with love</div>
          </aside>
          <main className="auth-redesign-content">
            <div className="auth-intro">
              <span className="section-eyebrow">Tài khoản khách hàng</span>
              <h1>Đăng ký</h1>
              <p>
                Tạo tài khoản để đặt sản phẩm len có sẵn và gửi yêu cầu handmade
                cá nhân hóa cho shop.
              </p>
            </div>

            <form className="auth-form" onSubmit={handleSubmit}>
              {message && <div className="alert alert-success">{message}</div>}
              {error && <div className="alert alert-danger">{error}</div>}

              <div className="mb-3">
                <label className="form-label" htmlFor="full_name">
                  Họ tên
                </label>
                <input
                  className="form-control"
                  id="full_name"
                  name="full_name"
                  type="text"
                  value={formData.full_name}
                  onChange={handleChange}
                  placeholder="Nguyen Van A"
                />
              </div>

              <div className="mb-3">
                <label className="form-label" htmlFor="email">
                  Email
                </label>
                <input
                  className="form-control"
                  id="email"
                  name="email"
                  type="email"
                  value={formData.email}
                  onChange={handleChange}
                  placeholder="email@example.com"
                />
              </div>

              <div className="mb-3">
                <label className="form-label" htmlFor="phone">
                  Số điện thoại
                </label>
                <input
                  className="form-control"
                  id="phone"
                  name="phone"
                  type="tel"
                  value={formData.phone}
                  onChange={handleChange}
                  placeholder="0900000000"
                />
              </div>

              <div className="mb-4">
                <label className="form-label" htmlFor="password">
                  Mật khẩu
                </label>
                <input
                  className="form-control"
                  id="password"
                  name="password"
                  type="password"
                  value={formData.password}
                  onChange={handleChange}
                  placeholder="Nhập mật khẩu"
                />
              </div>

              <button className="btn btn-primary-custom w-100" type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Đang đăng ký...' : 'Đăng ký'}
              </button>

              <p className="auth-switch">
                Đã có tài khoản? <Link to="/login">Đăng nhập</Link>
              </p>
            </form>
          </main>
        </div>
      </div>
    </section>
  )
}

export default Register
