import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../services/api'
import './ForgotPassword.css'

const initialValues = { email: '', otp: '', password: '', confirmPassword: '' }

const recoverySteps = [
  { id: 'email', title: 'Email', label: 'Nhận mã' },
  { id: 'otp', title: 'Xác minh', label: 'Nhập OTP' },
  { id: 'password', title: 'Mật khẩu mới', label: 'Hoàn tất' },
]

export default function ForgotPassword() {
  const [step, setStep] = useState('email')
  const [values, setValues] = useState(initialValues)
  const [resetToken, setResetToken] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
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

  const currentStep = recoverySteps.findIndex((item) => item.id === step)
  const isComplete = step === 'complete'

  return (
    <section className="auth-page forgot-password-page">
      <div className="container forgot-password-container">
        <main className="forgot-password-card" aria-labelledby="forgot-password-title">
          <Link className="forgot-password-brand" to="/" aria-label="Len Nhà Mình — về trang chủ">
            <img src="/images/logo-len-nha-minh.webp" alt="Len Nhà Mình · Handmade With Love" width="2172" height="724" />
          </Link>

          <div className="forgot-password-intro">
            <span className="forgot-password-eyebrow">Khôi phục tài khoản</span>
            <h1 id="forgot-password-title">{isComplete ? 'Đã đổi mật khẩu' : 'Quên mật khẩu?'}</h1>
            <p>
              {step === 'email' && 'Nhập email tài khoản để nhận mã xác minh đặt lại mật khẩu.'}
              {step === 'otp' && 'Nhập mã xác minh 6 chữ số đã được gửi đến email của bạn.'}
              {step === 'password' && 'Tạo mật khẩu mới để tiếp tục sử dụng tài khoản.'}
              {isComplete && 'Mật khẩu mới đã sẵn sàng. Bạn có thể đăng nhập lại.'}
            </p>
          </div>

          <ol className={`forgot-password-progress${isComplete ? ' is-complete' : ''}`} aria-label="Tiến trình khôi phục mật khẩu">
            {recoverySteps.map((item, index) => {
              const done = isComplete || index < currentStep
              const active = !isComplete && index === currentStep
              return (
                <li className={`${done ? 'is-done' : ''}${active ? ' is-active' : ''}`} key={item.id} aria-current={active ? 'step' : undefined}>
                  <span className="forgot-password-step-number">{done ? '✓' : `0${index + 1}`}</span>
                  <span className="forgot-password-step-copy">
                    <strong>{item.title}</strong>
                    <small>{item.label}</small>
                  </span>
                </li>
              )
            })}
          </ol>

          {notice && <div className="forgot-password-notice" role="status">{notice}</div>}
          {error && <div className="forgot-password-error" role="alert">{error}</div>}

          {step === 'email' && (
            <form className="forgot-password-form" onSubmit={requestOtp}>
              <label className="form-label" htmlFor="reset-email">Email tài khoản</label>
              <input id="reset-email" className="form-control" name="email" type="email" autoComplete="email" required maxLength={150} value={values.email} onChange={update} placeholder="email@example.com" />
              <p className="forgot-password-field-hint">Nếu email được đăng ký, hướng dẫn xác minh sẽ được gửi đến hộp thư của bạn.</p>
              <button className="btn btn-primary-custom w-100 forgot-password-submit" type="submit" disabled={busy}>
                {busy && <span className="forgot-password-spinner" aria-hidden="true" />}
                {busy ? 'Đang gửi yêu cầu…' : 'Gửi mã xác minh'}
              </button>
            </form>
          )}

          {step === 'otp' && (
            <form className="forgot-password-form" onSubmit={verifyOtp}>
              <label className="form-label" htmlFor="reset-otp">Mã xác minh</label>
              <input id="reset-otp" className="form-control forgot-otp-input" name="otp" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={values.otp} onChange={(event) => update({ target: { name: 'otp', value: event.target.value.replace(/\D/g, '').slice(0, 6) } })} placeholder="••••••" aria-describedby="reset-otp-hint" />
              <p className="forgot-password-field-hint" id="reset-otp-hint">Mã gồm 6 chữ số và có hiệu lực trong 5 phút.</p>
              <button className="btn btn-primary-custom w-100 forgot-password-submit" type="submit" disabled={busy || values.otp.length !== 6}>
                {busy && <span className="forgot-password-spinner" aria-hidden="true" />}
                {busy ? 'Đang xác minh…' : 'Xác minh mã'}
              </button>
              <div className="forgot-password-secondary-actions">
                <button className="forgot-text-button" type="button" disabled={busy} onClick={changeEmail}>Đổi email</button>
                <button className="forgot-text-button" type="button" disabled={busy} onClick={requestOtp}>Gửi lại mã</button>
              </div>
            </form>
          )}

          {step === 'password' && (
            <form className="forgot-password-form" onSubmit={resetPassword}>
              <label className="form-label" htmlFor="reset-password">Mật khẩu mới</label>
              <div className="forgot-password-input-wrap">
                <input id="reset-password" className="form-control" name="password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={8} maxLength={72} required value={values.password} onChange={update} placeholder="Nhập mật khẩu mới" aria-describedby="new-password-hint" />
                <button className="forgot-password-visibility" type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Ẩn mật khẩu mới' : 'Hiện mật khẩu mới'}>{showPassword ? 'Ẩn' : 'Hiện'}</button>
              </div>
              <p className="forgot-password-field-hint" id="new-password-hint">Mật khẩu cần có ít nhất 8 ký tự.</p>

              <label className="form-label" htmlFor="reset-confirm-password">Xác nhận mật khẩu mới</label>
              <div className="forgot-password-input-wrap">
                <input id="reset-confirm-password" className="form-control" name="confirmPassword" type={showConfirmPassword ? 'text' : 'password'} autoComplete="new-password" minLength={8} maxLength={72} required value={values.confirmPassword} onChange={update} placeholder="Nhập lại mật khẩu mới" />
                <button className="forgot-password-visibility" type="button" onClick={() => setShowConfirmPassword((visible) => !visible)} aria-label={showConfirmPassword ? 'Ẩn mật khẩu xác nhận' : 'Hiện mật khẩu xác nhận'}>{showConfirmPassword ? 'Ẩn' : 'Hiện'}</button>
              </div>
              <button className="btn btn-primary-custom w-100 forgot-password-submit" type="submit" disabled={busy || values.password.length < 8 || values.confirmPassword.length < 8}>
                {busy && <span className="forgot-password-spinner" aria-hidden="true" />}
                {busy ? 'Đang cập nhật…' : 'Đặt mật khẩu mới'}
              </button>
            </form>
          )}

          {isComplete ? (
            <Link className="btn btn-primary-custom w-100 forgot-password-submit" to="/login">Đến đăng nhập</Link>
          ) : (
            <p className="auth-switch forgot-password-back"><Link to="/login">Quay lại đăng nhập</Link></p>
          )}
        </main>
      </div>
    </section>
  )
}
