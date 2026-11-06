import { useEffect, useState } from 'react'
import { Navigate, Outlet, useNavigate } from 'react-router-dom'
import api from '../../services/api'
import AdminHeader from './AdminHeader'
import AdminSidebar from './AdminSidebar'

const getSavedUser = () => {
  try {
    const savedUser = localStorage.getItem('user')
    return savedUser ? JSON.parse(savedUser) : null
  } catch {
    localStorage.removeItem('user')
    return null
  }
}

function AdminLayout() {
  const navigate = useNavigate()
  const [user, setUser] = useState(getSavedUser)
  const [checking, setChecking] = useState(true)
  const [allowed, setAllowed] = useState(false)
  const [redirectPath, setRedirectPath] = useState('/login')
  const [sidebarOpen, setSidebarOpen] = useState(false)

  useEffect(() => {
    const verifyAdmin = async () => {
      const token = localStorage.getItem('token')

      if (!token) {
        setAllowed(false)
        setRedirectPath('/login')
        setChecking(false)
        return
      }

      try {
        const response = await api.get('/auth/me')
        const currentUser = response.data.user || response.data.data || response.data

        setUser(currentUser)
        localStorage.setItem('user', JSON.stringify(currentUser))
        setAllowed(currentUser?.role === 'admin')
        setRedirectPath(currentUser?.role === 'admin' ? '/admin' : '/')
      } catch {
        localStorage.removeItem('token')
        localStorage.removeItem('user')
        window.dispatchEvent(new Event('authChanged'))
        setAllowed(false)
        setRedirectPath('/login')
      } finally {
        setChecking(false)
      }
    }

    verifyAdmin()
  }, [])

  const handleLogout = () => {
    localStorage.removeItem('token')
    localStorage.removeItem('user')
    window.dispatchEvent(new Event('authChanged'))
    navigate('/login')
  }

  if (checking) {
    return (
      <div className="admin-auth-state">
        Đang kiểm tra quyền truy cập...
      </div>
    )
  }

  if (!allowed) {
    return <Navigate to={redirectPath} replace />
  }

  return (
    <div className="admin-layout">
      <AdminSidebar open={sidebarOpen} onLogout={handleLogout} />
      {sidebarOpen && (
        <button
          className="admin-sidebar-backdrop"
          type="button"
          aria-label="Đóng menu quản trị"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <div className="admin-main">
        <AdminHeader
          user={user}
          onToggleSidebar={() => setSidebarOpen((current) => !current)}
        />
        <main className="admin-content">
          <Outlet />
        </main>
      </div>
    </div>
  )
}

export default AdminLayout
