import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import api from '../services/api'
import AddressBook from './AccountAddressBook'
import LoyaltyDashboard from '../components/LoyaltyDashboard'
import './Account.css'

const getInitials = (name = '') => name.trim().split(/\s+/).filter(Boolean).slice(-2)
  .map((part) => part[0]?.toLocaleUpperCase('vi-VN')).join('') || 'KH'

const mergeSavedUser = (profile) => {
  let savedUser = {}
  try { savedUser = JSON.parse(localStorage.getItem('user') || '{}') || {} } catch { savedUser = {} }
  const mergedUser = { ...savedUser, ...profile }
  delete mergedUser.password
  delete mergedUser.password_hash
  localStorage.setItem('user', JSON.stringify(mergedUser))
  return mergedUser
}

function Account() {
  const [searchParams] = useSearchParams()
  const activeSection = searchParams.get('tab') === 'loyalty' ? 'loyalty' : 'profile'
  const [user, setUser] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [isEditingProfile, setIsEditingProfile] = useState(false)
  const [profileForm, setProfileForm] = useState({ full_name: '', phone: '' })
  const [profileErrors, setProfileErrors] = useState({})
  const [profileMessage, setProfileMessage] = useState('')
  const [isSavingProfile, setIsSavingProfile] = useState(false)
  const profileSubmission = useRef(false)
  const hasToken = Boolean(localStorage.getItem('token'))

  useEffect(() => {
    if (!hasToken) return undefined
    let active = true

    const loadAccount = async () => {
      setIsLoading(true)
      setError('')
      try {
        const response = await api.get('/auth/me')
        const currentUser = response.data?.user || response.data?.data || response.data
        if (!active) return

        if (currentUser?.role === 'admin') {
          setUser(null)
          setSessionExpired(false)
          return
        }

        setUser(currentUser)
        setProfileForm({ full_name: currentUser.full_name || '', phone: currentUser.phone || '' })
        mergeSavedUser(currentUser)
      } catch (requestError) {
        if (!active) return
        if (requestError.response?.status === 401) {
          localStorage.removeItem('token')
          localStorage.removeItem('user')
          window.dispatchEvent(new Event('authChanged'))
          setSessionExpired(true)
        } else {
          setError(requestError.response?.data?.message || 'Không thể tải thông tin tài khoản.')
        }
      } finally {
        if (active) setIsLoading(false)
      }
    }

    loadAccount()
    return () => { active = false }
  }, [hasToken, retryKey])

  if (!hasToken || sessionExpired) return <Navigate to="/login" replace state={{ from: '/account' }} />
  if (!isLoading && user === null && !error) return <Navigate to="/admin" replace />

  const retry = () => setRetryKey((value) => value + 1)

  const startEditingProfile = () => {
    setProfileForm({ full_name: user.full_name || '', phone: user.phone || '' })
    setProfileErrors({})
    setProfileMessage('')
    setIsEditingProfile(true)
  }

  const cancelEditingProfile = () => {
    setProfileForm({ full_name: user.full_name || '', phone: user.phone || '' })
    setProfileErrors({})
    setProfileMessage('')
    setIsEditingProfile(false)
  }

  const handleProfileChange = (event) => {
    const { name, value } = event.target
    setProfileForm((current) => ({ ...current, [name]: value }))
    setProfileErrors((current) => ({ ...current, [name]: '' }))
    setProfileMessage('')
  }

  const handleProfileSubmit = async (event) => {
    event.preventDefault()
    if (profileSubmission.current) return

    const nextErrors = {}
    if (!profileForm.full_name.trim()) nextErrors.full_name = 'Vui lòng nhập họ và tên.'
    if (profileForm.phone.trim() && !/^\+?[0-9\s().-]{8,20}$/.test(profileForm.phone.trim())) {
      nextErrors.phone = 'Vui lòng nhập số điện thoại hợp lệ.'
    }
    if (Object.values(nextErrors).some(Boolean)) {
      setProfileErrors(nextErrors)
      return
    }

    profileSubmission.current = true
    setIsSavingProfile(true)
    setProfileErrors({})
    setProfileMessage('')
    try {
      const response = await api.patch('/auth/me', {
        full_name: profileForm.full_name,
        phone: profileForm.phone,
      })
      const updatedUser = response.data?.user || response.data?.data?.user
      if (!response.data?.success || !updatedUser) throw new Error('Phản hồi cập nhật hồ sơ không hợp lệ.')

      setUser((current) => ({ ...current, ...updatedUser }))
      setProfileForm({ full_name: updatedUser.full_name || '', phone: updatedUser.phone || '' })
      mergeSavedUser(updatedUser)
      window.dispatchEvent(new Event('authChanged'))
      setIsEditingProfile(false)
      setProfileMessage(response.data.message || 'Đã cập nhật hồ sơ cá nhân.')
    } catch (requestError) {
      const serverFields = requestError.response?.data?.fields
      if (serverFields && typeof serverFields === 'object') setProfileErrors(serverFields)
      else setProfileMessage(requestError.response?.data?.message || requestError.message || 'Không thể cập nhật hồ sơ. Thông tin cũ vẫn được giữ nguyên.')
    } finally {
      profileSubmission.current = false
      setIsSavingProfile(false)
    }
  }

  return (
    <main className="account-page">
      <div className="account-container">
        <nav className="account-breadcrumb" aria-label="Điều hướng">
          <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span><span>Tài khoản của tôi</span>
        </nav>

        <header className="account-heading">
          <span className="account-eyebrow">Khu vực cá nhân</span>
          <h1>{activeSection === 'loyalty' ? 'Tích điểm & Đổi thưởng' : 'Tài khoản của tôi'}</h1>
          <p>{activeSection === 'loyalty' ? 'Theo dõi điểm tích lũy và đổi lấy ưu đãi dành riêng cho bạn.' : 'Quản lý thông tin và theo dõi những đơn hàng của bạn.'}</p>
        </header>

        {error ? (
          <section className="account-state account-state--error" role="alert">
            <strong>Chưa tải được thông tin</strong>
            <p>{error}</p>
            <button type="button" onClick={retry}>Thử lại</button>
          </section>
        ) : isLoading || !user ? (
          <section className="account-state" role="status" aria-live="polite">Đang tải thông tin tài khoản…</section>
        ) : (
          <div className="account-layout">
            <aside className="account-sidebar">
              <section className="account-identity-card">
                <span className="account-avatar" aria-hidden="true">{getInitials(user.full_name)}</span>
                <strong>{user.full_name || 'Khách hàng'}</strong>
                <span>{user.email || 'Email chưa cập nhật'}</span>
                <small>Thành viên Len Nhà Mình</small>
              </section>
              <nav className="account-side-nav" aria-label="Khu vực tài khoản">
                <span className="account-side-nav__label">Quản lý của bạn</span>
                <Link className={activeSection === 'profile' ? 'is-active' : ''} to="/account" aria-current={activeSection === 'profile' ? 'page' : undefined}><span aria-hidden="true">◉</span>Thông tin tài khoản</Link>
                <Link className={activeSection === 'loyalty' ? 'is-active' : ''} to="/account?tab=loyalty" aria-current={activeSection === 'loyalty' ? 'page' : undefined}><span aria-hidden="true">✧</span>Tích điểm & Đổi thưởng</Link>
                <Link to="/orders"><span aria-hidden="true">▣</span>Đơn hàng</Link>
                <Link to="/my-custom-requests"><span aria-hidden="true">✦</span>Yêu cầu handmade</Link>
                <Link to="/favorites"><span aria-hidden="true">♡</span>Sản phẩm yêu thích</Link>
              </nav>
            </aside>

            <div className="account-main-column">
            {activeSection === 'loyalty' ? <LoyaltyDashboard /> : <>
            <section className="account-profile-card" aria-labelledby="account-profile-title">
              <div className="account-card-heading">
                <div><span>Hồ sơ cá nhân</span><h2 id="account-profile-title">Thông tin tài khoản</h2></div>
                {!isEditingProfile && <button type="button" className="account-profile-edit-button" onClick={startEditingProfile}>Chỉnh sửa hồ sơ</button>}
              </div>
              {profileMessage && <p className="account-profile-message" role={profileMessage.startsWith('Không thể') ? 'alert' : 'status'}>{profileMessage}</p>}
              {isEditingProfile ? (
                <form className="account-profile-form" onSubmit={handleProfileSubmit} noValidate>
                  <label htmlFor="account-full-name">Họ và tên</label>
                  <input id="account-full-name" name="full_name" autoComplete="name" value={profileForm.full_name} onChange={handleProfileChange} aria-invalid={Boolean(profileErrors.full_name)} aria-describedby={profileErrors.full_name ? 'account-full-name-error' : undefined} />
                  {profileErrors.full_name && <span className="account-profile-field-error" id="account-full-name-error">{profileErrors.full_name}</span>}

                  <label htmlFor="account-email">Email</label>
                  <input id="account-email" value={user.email || ''} readOnly aria-readonly="true" />
                  <small>Email không thể chỉnh sửa tại đây.</small>

                  <label htmlFor="account-phone">Số điện thoại</label>
                  <input id="account-phone" name="phone" type="tel" autoComplete="tel" value={profileForm.phone} onChange={handleProfileChange} aria-invalid={Boolean(profileErrors.phone)} aria-describedby={profileErrors.phone ? 'account-phone-error' : undefined} />
                  {profileErrors.phone && <span className="account-profile-field-error" id="account-phone-error">{profileErrors.phone}</span>}

                  <div className="account-profile-form-actions">
                    <button type="button" className="is-secondary" onClick={cancelEditingProfile} disabled={isSavingProfile}>Hủy</button>
                    <button type="submit" disabled={isSavingProfile}>{isSavingProfile ? 'Đang lưu…' : 'Lưu thay đổi'}</button>
                  </div>
                </form>
              ) : (
                <>
                  <dl className="account-profile-fields">
                    <div><dt>Họ và tên</dt><dd>{user.full_name || 'Chưa cập nhật'}</dd></div>
                    <div><dt>Email</dt><dd>{user.email || 'Chưa cập nhật'}</dd></div>
                    <div><dt>Số điện thoại</dt><dd>{user.phone || 'Chưa cập nhật'}</dd></div>
                  </dl>
                  <p className="account-profile-note">Hồ sơ được cập nhật trong tài khoản của bạn.</p>
                </>
              )}
            </section>
            <AddressBook />
            </>}
            </div>
          </div>
        )}
      </div>
    </main>
  )
}

export default Account
