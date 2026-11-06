import { Link, NavLink } from 'react-router-dom'

const items = [
  { path: '/admin/products', label: 'Sản phẩm' },
  { path: '/admin/orders', label: 'Đơn hàng' },
  { path: '/admin/custom-requests', label: 'Yêu cầu Handmade' },
]

function AdminNav() {
  return (
    <aside className="admin-dashboard-nav" aria-label="Admin navigation">
      <div className="admin-nav-title">
        <span>LH</span>
        <div>
          <strong>Quản trị</strong>
          <small>Len Handmade</small>
        </div>
      </div>

      <div className="admin-nav-links">
        {items.map((item) => (
          <NavLink
            className={({ isActive }) =>
              isActive ? 'admin-dashboard-link active' : 'admin-dashboard-link'
            }
            to={item.path}
            key={item.path}
          >
            {item.label}
          </NavLink>
        ))}
      </div>

      <Link className="admin-store-link" to="/">
        Về website
      </Link>
    </aside>
  )
}

export default AdminNav
