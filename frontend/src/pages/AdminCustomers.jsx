import { useEffect, useState } from 'react'
import ConfirmDialog from '../components/ConfirmDialog'
import api from '../services/api'
import AdminLoyaltyPanel from '../components/AdminLoyaltyPanel'
import './AdminCustomers.css'

const formatDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN') : ''

function AdminCustomers() {
  const [customers, setCustomers] = useState([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [deletingCustomerId, setDeletingCustomerId] = useState(null)
  const [customerToDelete, setCustomerToDelete] = useState(null)
  const [section, setSection] = useState(() => new URLSearchParams(window.location.search).has('tab') ? 'loyalty' : 'customers')

  const loadCustomers = async () => {
    const response = await api.get('/admin/customers')
    setCustomers(response.data.data || [])
  }

  useEffect(() => {
    loadCustomers().catch((requestError) => {
      setError(requestError.response?.data?.message || 'Không thể tải danh sách khách hàng.')
    })
  }, [])

  const handleDeleteCustomer = async (customer) => {
    try {
      setMessage('')
      setError('')
      setDeletingCustomerId(customer.id)
      await api.delete(`/admin/customers/${customer.id}`)
      setCustomers((currentCustomers) => (
        currentCustomers.filter((item) => item.id !== customer.id)
      ))
      setMessage('Xóa khách hàng thành công.')
      setCustomerToDelete(null)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể xóa khách hàng. Vui lòng thử lại.')
    } finally {
      setDeletingCustomerId(null)
    }
  }

  return (
    <section className="admin-page admin-customers-page">
      <div className="admin-page-heading">
        <span className="admin-customers-heading-icon" aria-hidden="true">♙</span>
        <div className="admin-customers-heading-copy">
          <span>Khách hàng</span>
          <h1>Quản lý khách hàng</h1>
          <p>Quản lý hồ sơ khách hàng và chương trình tích điểm tại một nơi.</p>
        </div>
      </div>

      {message && <div className="alert alert-success">{message}</div>}
      {error && <div className="alert alert-danger">{error}</div>}

      <div className="admin-customer-section-tabs" role="tablist" aria-label="Quản lý khách hàng">
        <button type="button" role="tab" aria-selected={section === 'customers'} className={section === 'customers' ? 'is-active' : ''} onClick={() => setSection('customers')}>Khách hàng</button>
        <button type="button" role="tab" aria-selected={section === 'loyalty'} className={section === 'loyalty' ? 'is-active' : ''} onClick={() => setSection('loyalty')}>Tích điểm & đổi thưởng</button>
      </div>

      {section === 'loyalty' ? <AdminLoyaltyPanel /> : <>

      <div className="admin-table-card">
        <div className="table-responsive">
          <table className="table align-middle">
            <thead>
              <tr>
                <th>ID</th>
                <th>Khách hàng</th>
                <th>Email</th>
                <th>Số điện thoại</th>
                <th>Trạng thái</th>
                <th>Ngày tạo</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {customers.map((customer) => (
                <tr key={customer.id}>
                  <td>{customer.id}</td>
                  <td><strong>{customer.full_name}</strong></td>
                  <td>{customer.email}</td>
                  <td>{customer.phone || 'Chưa có'}</td>
                  <td>
                    <span className={`admin-status-badge ${customer.status}`}>
                      {customer.status}
                    </span>
                  </td>
                  <td>{formatDate(customer.created_at)}</td>
                  <td>
                    <button
                      className="admin-delete-button"
                      disabled={deletingCustomerId === customer.id}
                      type="button"
                      onClick={() => setCustomerToDelete(customer)}
                    >
                      {deletingCustomerId === customer.id ? 'Đang xóa' : 'Xóa'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {customers.length === 0 && <p>Chưa có khách hàng nào.</p>}
      </div></>}
      <ConfirmDialog
        open={Boolean(customerToDelete)}
        title="Xóa khách hàng khỏi danh sách?"
        message={customerToDelete ? `Tài khoản "${customerToDelete.full_name}" sẽ được chuyển sang trạng thái không hoạt động.` : ''}
        confirmLabel="Xóa khách hàng"
        tone="danger"
        isLoading={Boolean(customerToDelete && deletingCustomerId === customerToDelete.id)}
        onCancel={() => setCustomerToDelete(null)}
        onConfirm={() => handleDeleteCustomer(customerToDelete)}
      />
    </section>
  )
}

export default AdminCustomers
