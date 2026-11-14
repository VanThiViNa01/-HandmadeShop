import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../services/api'
import './ForgotPassword.css'

const initialValues = { email: '', otp: '', password: '', confirmPassword: '' }

export default function ForgotPassword() {
  const [step, setStep] = useState('email')
  const [values, setValues] = useState(initialValues)
  const [resetToken, setResetToken] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  const update = (event) => setValues((current) => ({ ...current, [event.target.name]: event.target.value }))
  const run = async (operation) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await operation()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể xử lý yêu cầu lúc này. Vui lòng thử lại.')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const requestOtp = (event) => {
    event.preventDefault()
    return run(async () => {
      const response = await api.post('/auth/forgot-password', { email: values.email.trim() })
      setNotice(response.data?.message || 'Yêu cầu đã được tiếp nhận. Nếu email thuộc tài khoản khách hàng, mã xác minh sẽ được gửi.')
      setValues((current) => ({ ...current, otp: '' }))
      setResetToken('')
      setStep('otp')
    })
  }

  const verifyOtp = (event) => {
    event.preventDefault()
    return run(async () => {
      const response = await api.post('/auth/verify-reset-otp', { email: values.email.trim(), otp: values.otp })
      setResetToken(response.data.resetToken)
      setStep('password')
      setNotice('Email đã được xác minh. Hãy tạo mật khẩu mới.')
    })
  }

  const resetPassword = (event) => {
    event.preventDefault()
    if (values.password !== values.confirmPassword) {
      setError('Mật khẩu xác nhận chưa khớp.')
      return
    }
    return run(async () => {
      const response = await api.post('/auth/reset-password', {
        email: values.email.trim(),
        resetToken,
        newPassword: values.password,
      })
      setStep('complete')
      setResetToken('')
      setValues((current) => ({ ...current, password: '', confirmPassword: '', otp: '' }))
      setNotice(response.data.message)
    })
  }

  const changeEmail = () => {
    setValues((current) => ({ ...current, otp: '' }))
    setResetToken('')
    setNotice('')
    setError('')
    setStep('email')
  }

  return (
    <section className="auth-page forgot-password-page">
      <div className="container">
        <div className="auth-card auth-card-narrow forgot-password-card">
          <div className="forgot-password-mark" aria-hidden="true">LH</div>
          <div className="auth-intro">
            <span className="section-eyebrow">Tài khoản Len Nhà Mình</span>
            <h1>{step === 'complete' ? 'Đã đổi mật khẩu' : 'Quên mật khẩu?'}</h1>
            <p>
              {step === 'email' && 'Nhập email tài khoản để nhận mã xác minh đặt lại mật khẩu.'}
              {step === 'otp' && 'Nhập mã 6 chữ số. Mã chỉ có hiệu lực trong 5 phút.'}
              {step === 'password' && 'Tạo mật khẩu mới để tiếp tục sử dụng tài khoản.'}
              {step === 'complete' && 'Bạn có thể đăng nhập bằng mật khẩu mới ngay bây giờ.'}
            </p>
          </div>

          {notice && <div className="forgot-password-notice" role="status">{notice}</div>}
          {error && <div className="alert alert-danger" role="alert">{error}</div>}

          {step === 'email' && (
            <form className="auth-form" onSubmit={requestOtp}>
              <label className="form-label" htmlFor="reset-email">Email</label>
              <input id="reset-email" className="form-control" name="email" type="email" autoComplete="email" required maxLength={150} value={values.email} onChange={update} placeholder="email@example.com" />
              <button className="btn btn-primary-custom w-100" type="submit" disabled={busy}>{busy ? 'Đang gửi yêu cầu…' : 'Tiếp tục'}</button>
            </form>
          )}

          {step === 'otp' && (
            <form className="auth-form" onSubmit={verifyOtp}>
              <label className="form-label" htmlFor="reset-otp">Mã xác minh</label>
              <input id="reset-otp" className="form-control forgot-otp-input" name="otp" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={values.otp} onChange={(event) => update({ target: { name: 'otp', value: event.target.value.replace(/\D/g, '').slice(0, 6) } })} placeholder="000000" />
              <button className="btn btn-primary-custom w-100" type="submit" disabled={busy || values.otp.length !== 6}>{busy ? 'Đang xác minh…' : 'Xác minh mã'}</button>
              <button className="forgot-text-button" type="button" disabled={busy} onClick={changeEmail}>Đổi email</button>
              <button className="forgot-text-button" type="button" disabled={busy} onClick={requestOtp}>Gửi lại mã</button>
            </form>
          )}

          {step === 'password' && (
            <form className="auth-form" onSubmit={resetPassword}>
              <label className="form-label" htmlFor="reset-password">Mật khẩu mới</label>
              <input id="reset-password" className="form-control" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={72} required value={values.password} onChange={update} placeholder="Tối thiểu 8 ký tự" />
              <label className="form-label" htmlFor="reset-confirm-password">Nhập lại mật khẩu</label>
              <input id="reset-confirm-password" className="form-control" name="confirmPassword" type="password" autoComplete="new-password" minLength={8} maxLength={72} required value={values.confirmPassword} onChange={update} placeholder="Nhập lại mật khẩu mới" />
              <button className="btn btn-primary-custom w-100" type="submit" disabled={busy}>{busy ? 'Đang cập nhật…' : 'Đặt mật khẩu mới'}</button>
            </form>
          )}

          {step === 'complete' ? <Link className="btn btn-primary-custom w-100" to="/login">Đến đăng nhập</Link> : <p className="auth-switch"><Link to="/login">Quay lại đăng nhập</Link></p>}
        </div>
      </div>
    </section>
  )
}
