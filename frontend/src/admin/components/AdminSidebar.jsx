import { Link, NavLink } from 'react-router-dom'
import AdminIcon from './AdminIcon'
import './AdminSidebar.css'

const menuItems = [
  { path: '/admin', label: 'Tổng quan', icon: 'dashboard', end: true },
  { path: '/admin/products', label: 'Sản phẩm', icon: 'package' },
  { path: '/admin/categories', label: 'Danh mục', icon: 'grid' },
  { path: '/admin/vouchers', label: 'Mã giảm giá', icon: 'tag' },
  { path: '/admin/orders', label: 'Đơn hàng', icon: 'bag' },
  { path: '/admin/sepay-events', label: 'Đối soát SePay', icon: 'file' },
  { path: '/admin/custom-requests', label: 'Yêu cầu Handmade', icon: 'file' },
  { path: '/admin/ai-image-test', label: 'Thử ảnh AI', icon: 'sparkles' },
  { path: '/admin/customers', label: 'Khách hàng', icon: 'users' },
]

function AdminSidebar({ open, onLogout }) {
  return (
    <aside className={open ? 'admin-sidebar open' : 'admin-sidebar'}>
      <Link className="admin-sidebar-brand admin-sidebar-brand--image" to="/admin" aria-label="Len Nhà Mình - Tổng quan quản trị">
        <img className="admin-sidebar-brand-logo" src="/images/logo-len-nha-minh.webp" alt="Len Nhà Mình · Handmade with love" width="2172" height="724" />
      </Link>

      <nav className="admin-sidebar-menu" aria-label="Admin menu">
        {menuItems.map((item) => (
          <NavLink
            className={({ isActive }) =>
              isActive ? 'admin-sidebar-link active' : 'admin-sidebar-link'
            }
            end={item.end}
            key={item.path}
            to={item.path}
          >
            <AdminIcon name={item.icon} />
            {item.label}
          </NavLink>
        ))}
      </nav>

      <div className="admin-sidebar-footer">
        <Link className="admin-sidebar-secondary" to="/">
          <AdminIcon name="store" />
          Về trang bán hàng
        </Link>
        <button type="button" onClick={onLogout}>
          <AdminIcon name="logout" />
          Đăng xuất
        </button>
      </div>
    </aside>
  )
}

export default AdminSidebar

