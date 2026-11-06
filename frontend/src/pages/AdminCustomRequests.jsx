import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../services/api'
import './AdminCustomRequests.css'

const statusOptions = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'pending', label: 'Chờ tiếp nhận' },
  { value: 'accepted', label: 'Đã tiếp nhận' },
  { value: 'discussing', label: 'Đang trao đổi' },
  { value: 'designing', label: 'Đang thiết kế' },
  { value: 'waiting_design_approval', label: 'Chờ khách duyệt mẫu' },
  { value: 'revision_requested', label: 'Chờ chỉnh sửa' },
  { value: 'waiting_quotation', label: 'Chờ khách xác nhận báo giá' },
  { value: 'quotation_adjustment_requested', label: 'Khách yêu cầu điều chỉnh báo giá' },
  { value: 'quotation_confirmed', label: 'Đã xác nhận báo giá' },
  { value: 'converted_to_order', label: 'Đã tạo đơn hàng' },
  { value: 'need_more_info', label: 'Cần bổ sung thông tin' },
  { value: 'rejected', label: 'Đã từ chối' },
  { value: 'cancelled', label: 'Đã hủy' },
]

const formatDate = (value) => value ? new Date(value).toLocaleDateString('vi-VN') : ''

const getStatusClass = (value = '') => {
  if (['rejected', 'cancelled'].includes(value)) return 'danger'
  if (['design_approved', 'quotation_confirmed', 'converted_to_order'].includes(value)) return 'success'
  if (['accepted', 'discussing', 'designing', 'waiting_design_approval'].includes(value)) return 'sage'
  if (['revision_requested', 'quotation_adjustment_requested', 'need_more_info'].includes(value)) return 'pink'
  return 'warning'
}

function AdminCustomRequests() {
  const [requests, setRequests] = useState([])
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [isLoading, setIsLoading] = useState(false)

  const loadRequests = async (nextStatus = status) => {
    setError('')
    setIsLoading(true)
    try {
      const response = await api.get('/custom-requests/admin/all', {
        params: { status: nextStatus },
      })
      setRequests(response.data.data || [])
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể tải yêu cầu Handmade.')
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    loadRequests().catch((requestError) => {
      setError(requestError.response?.data?.message || 'Không thể tải yêu cầu Handmade.')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleStatusChange = (event) => {
    const nextStatus = event.target.value
    setStatus(nextStatus)
    setError('')
    loadRequests(nextStatus)
  }

  const normalizedSearch = search.trim().toLocaleLowerCase('vi')
  const visibleRequests = requests.filter((request) => !normalizedSearch || [
    request.request_code, request.customer_name, request.customer_email,
    request.customer_phone, request.product_type, request.title,
  ].some((value) => String(value || '').toLocaleLowerCase('vi').includes(normalizedSearch)))
  const countStatuses = values => visibleRequests.filter(request => values.includes(request.status)).length
  const summary = [
    { label: 'Đang hiển thị', value: visibleRequests.length, tone: 'total' },
    { label: 'Chờ tiếp nhận', value: countStatuses(['pending']), tone: 'new' },
    { label: 'Chờ khách phản hồi', value: countStatuses(['waiting_design_approval', 'waiting_quotation']), tone: 'waiting' },
    { label: 'Đang xử lý', value: countStatuses(['accepted', 'discussing', 'designing', 'revision_requested', 'quotation_adjustment_requested', 'need_more_info']), tone: 'active' },
  ]

  return (
    <section className="admin-page admin-custom-requests-page">
      <header className="custom-requests-hero">
        <div className="custom-requests-hero-copy">
          <span className="custom-requests-kicker"><span aria-hidden="true">✦</span> KHÔNG GIAN ĐẶT RIÊNG</span>
          <h1>Yêu cầu Handmade</h1>
          <p>Theo dõi từng ý tưởng và xử lý yêu cầu của khách hàng.</p>
        </div>
        <div className="custom-requests-hero-actions">
          <div className="custom-requests-total" aria-live="polite">
            <strong>{visibleRequests.length}</strong><span>đang hiển thị</span>
          </div>
          <button type="button" className="custom-requests-refresh" onClick={() => loadRequests()} disabled={isLoading}>
            <span aria-hidden="true" className={isLoading ? 'is-spinning' : ''}>↻</span>{isLoading ? 'Đang tải' : 'Làm mới'}
          </button>
        </div>
      </header>

      <div className="custom-requests-summary" aria-label="Tóm tắt danh sách hiện tại">
        {summary.map(item => <div className={`custom-requests-summary-item is-${item.tone}`} key={item.label}>
          <span>{item.label}</span><strong>{item.value}</strong>
        </div>)}
      </div>

      {error && <div className="alert alert-danger custom-requests-error" role="alert">
        <span>{error}</span><button type="button" className="btn btn-outline-custom" onClick={() => loadRequests()}>Thử lại</button>
      </div>}

      <div className="custom-requests-toolbar">
        <label className="custom-requests-search">
          <span>Tìm nhanh</span>
          <span className="custom-requests-search-box">
            <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></svg>
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Mã yêu cầu, tên khách hoặc sản phẩm" />
          </span>
        </label>
        <label className="custom-requests-status-filter">
          <span>Lọc trạng thái</span>
          <select className="form-select" value={status} onChange={handleStatusChange}>
            {statusOptions.map((item) => (
              <option value={item.value} key={item.value}>{item.label}</option>
            ))}
          </select>
        </label>
        <span className="custom-requests-filter-hint">{status || search ? `${visibleRequests.length} kết quả phù hợp` : 'Tất cả yêu cầu mới nhất'}</span>
      </div>

      <div className="custom-requests-results" aria-live="polite">
        {isLoading && requests.length === 0 ? <div className="custom-requests-empty"><span className="custom-requests-loader" aria-hidden="true" /><strong>Đang tải yêu cầu</strong><span>Danh sách sẽ sẵn sàng trong giây lát.</span></div> : null}
        {!isLoading && !error && visibleRequests.length === 0 && <div className="custom-requests-empty">
          <span className="custom-requests-empty-icon" aria-hidden="true">⌕</span>
          <strong>{requests.length ? 'Không tìm thấy yêu cầu phù hợp' : 'Chưa có yêu cầu Handmade'}</strong>
          <span>{requests.length ? 'Thử đổi từ khóa hoặc trạng thái lọc.' : 'Yêu cầu mới của khách sẽ xuất hiện tại đây.'}</span>
        </div>}
        {visibleRequests.length > 0 && <div className="custom-requests-list">
          {visibleRequests.map((request) => (
            <article className="custom-request-row" key={request.id}>
              <div className="custom-request-row-marker" aria-hidden="true"><span>✦</span></div>
              <div className="custom-request-main">
                <div className="custom-request-meta-line"><span className="custom-request-code">{request.request_code}</span><span>{formatDate(request.created_at)}</span></div>
                <h2>{request.title}</h2>
                <div className="custom-request-product-line"><span>{request.product_type}</span>{request.quantity && <><i aria-hidden="true">·</i><span>{request.quantity} sản phẩm</span></>}{request.color && <><i aria-hidden="true">·</i><span>{request.color}</span></>}{request.size && <><i aria-hidden="true">·</i><span>{request.size}</span></>}</div>
              </div>
              <div className="custom-request-customer">
                <span className="custom-request-avatar" aria-hidden="true">{String(request.customer_name || '?').trim().charAt(0).toLocaleUpperCase('vi')}</span>
                <div><strong>{request.customer_name || 'Khách hàng'}</strong><span>{request.customer_email || 'Chưa có email'}</span>{request.customer_phone && <span>{request.customer_phone}</span>}</div>
              </div>
              <div className="custom-request-status-area">
                <span className={`admin-status-badge ${getStatusClass(request.status)}`}>{request.status_label || statusOptions.find(item => item.value === request.status)?.label || 'Chưa rõ trạng thái'}</span>
              </div>
              <Link className="custom-request-open" to={`/admin/custom-requests/${request.id}`} aria-label={`Mở và xử lý ${request.request_code}`}>
                Xử lý <span aria-hidden="true">↗</span>
              </Link>
            </article>
          ))}
        </div>}
      </div>
    </section>
  )
}

export default AdminCustomRequests
