import NotificationBell from '../../components/NotificationBell'

function AdminHeader({ user, onToggleSidebar }) {
  return (
    <header className="admin-topbar">
      <button
        className="admin-menu-toggle"
        type="button"
        onClick={onToggleSidebar}
        aria-label="Mở menu quản trị"
      >
        ☰
      </button>

      <div>
        <strong>Xin chào, Admin</strong>
        <span>Chúc bạn một ngày làm việc hiệu quả!</span>
      </div>

      <div className="admin-profile-chip">
        <span>{user?.full_name?.charAt(0)?.toUpperCase() || 'A'}</span>
        <div>
          <strong>Quản trị viên</strong>
          <small>{user?.full_name || 'Admin'}</small>
        </div>
      </div>
      <NotificationBell key={user?.id || 'admin'} user={user} />
    </header>
  )
}

export default AdminHeader
