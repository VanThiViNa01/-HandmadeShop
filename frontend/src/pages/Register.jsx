import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'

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
    <section className="auth-page">
      <div className="container">
        <div className="auth-card">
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
        </div>
      </div>
    </section>
  )
}

export default Register
