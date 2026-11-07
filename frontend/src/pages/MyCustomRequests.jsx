import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import './MyCustomRequests.css'

const requestStatusOrder = [
  'pending', 'need_more_info', 'accepted', 'discussing', 'designing', 'waiting_design_approval',
  'revision_requested', 'design_approved', 'waiting_quotation', 'quotation_adjustment_requested',
  'quotation_confirmed', 'converted_to_order', 'rejected', 'cancelled',
]

const getStatusTone = (status) => {
  if (['rejected', 'cancelled'].includes(status)) return 'is-cancelled'
  if (status === 'converted_to_order') return 'is-complete'
  if (['accepted', 'design_approved', 'quotation_confirmed'].includes(status)) return 'is-confirmed'
  if (['pending', 'need_more_info'].includes(status)) return 'is-pending'
  return 'is-active'
}

const formatDate = (value) => {
  if (!value) return 'Ngày chưa cập nhật'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Ngày chưa cập nhật'
  return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)
}

function MyCustomRequests() {
  const navigate = useNavigate()
  const [requests, setRequests] = useState([])
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [keyword, setKeyword] = useState('')
  const [activeStatus, setActiveStatus] = useState('all')
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login')
      return undefined
    }

    let active = true
    const loadRequests = async () => {
      setIsLoading(true)
      setError('')
      try {
        const response = await api.get('/custom-requests/my')
        if (active) setRequests(response.data.data || [])
      } catch (requestError) {
        if (active) setError(requestError.response?.data?.message || 'Không thể tải yêu cầu của bạn.')
      } finally {
        if (active) setIsLoading(false)
      }
    }

    loadRequests()
    return () => { active = false }
  }, [navigate, reloadKey])

  const statusFilters = useMemo(() => {
    const present = new Map()
    requests.forEach((request) => {
      if (!request.status || present.has(request.status)) return
      present.set(request.status, request.status_label || request.status)
    })
    return [...present.entries()]
      .sort(([left], [right]) => {
        const leftIndex = requestStatusOrder.indexOf(left)
        const rightIndex = requestStatusOrder.indexOf(right)
        return (leftIndex < 0 ? requestStatusOrder.length : leftIndex) - (rightIndex < 0 ? requestStatusOrder.length : rightIndex)
      })
      .map(([value, label]) => ({ value, label }))
  }, [requests])

  const sortedRequests = useMemo(() => [...requests].sort((left, right) => {
    const leftDate = new Date(left.created_at || 0).getTime() || 0
    const rightDate = new Date(right.created_at || 0).getTime() || 0
    return rightDate - leftDate
  }), [requests])

  const filteredRequests = useMemo(() => {
    const searchText = keyword.trim().toLocaleLowerCase('vi')
    return sortedRequests.filter((request) => {
      const matchesStatus = activeStatus === 'all' || request.status === activeStatus
      const searchableText = `${request.request_code || ''} ${request.title || ''} ${request.product_type || ''}`.toLocaleLowerCase('vi')
      return matchesStatus && (!searchText || searchableText.includes(searchText))
    })
  }, [activeStatus, keyword, sortedRequests])

  const statusCount = (status) => status === 'all'
    ? requests.length
    : requests.filter((request) => request.status === status).length

  const retry = () => {
    setIsLoading(true)
    setError('')
    setReloadKey((value) => value + 1)
  }

  return (
    <main className="customer-requests-page">
      <div className="cr-container">
        <nav className="cr-breadcrumb" aria-label="Điều hướng">
          <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span><span>Yêu cầu của tôi</span>
        </nav>

        <header className="cr-heading">
          <div>
            <span className="cr-eyebrow">Đặt riêng theo ý tưởng</span>
            <h1>Yêu cầu của tôi</h1>
            <p>Theo dõi phản hồi, mẫu thiết kế và báo giá từ cửa hàng.</p>
          </div>
          <Link className="cr-create-button" to="/custom-request"><span aria-hidden="true">＋</span> Tạo yêu cầu mới</Link>
        </header>

        {!isLoading && !error && requests.length > 0 && (
          <section className="cr-toolbar" aria-label="Tìm kiếm và lọc yêu cầu">
            <label className="cr-search">
              <span aria-hidden="true">⌕</span>
              <input type="search" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="Tìm mã yêu cầu hoặc sản phẩm" aria-label="Tìm yêu cầu" />
              {keyword && <button type="button" onClick={() => setKeyword('')} aria-label="Xóa từ khóa">×</button>}
            </label>
            <div className="cr-filters" role="group" aria-label="Lọc theo trạng thái yêu cầu">
              <button type="button" className={activeStatus === 'all' ? 'is-selected' : ''} aria-pressed={activeStatus === 'all'} onClick={() => setActiveStatus('all')}>Tất cả <span>{requests.length}</span></button>
              {statusFilters.map((status) => (
                <button type="button" key={status.value} className={activeStatus === status.value ? 'is-selected' : ''} aria-pressed={activeStatus === status.value} onClick={() => setActiveStatus(status.value)}>
                  {status.label} <span>{statusCount(status.value)}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {isLoading && <div className="cr-skeleton-list" role="status" aria-label="Đang tải yêu cầu" aria-busy="true">
          {[0, 1, 2].map((item) => <div className="cr-skeleton" key={item}><i /><div><i /><i /></div><i /></div>)}
        </div>}

        {error && <div className="cr-error" role="alert"><div><strong>Chưa thể tải danh sách</strong><span>{error}</span></div><button type="button" onClick={retry}>Thử lại</button></div>}

        {!isLoading && !error && requests.length === 0 && (
          <div className="cr-empty">
            <span className="cr-empty-mark" aria-hidden="true">LH</span>
            <h2>Bạn chưa có yêu cầu đặt riêng</h2>
            <p>Gửi ý tưởng món len bạn mong muốn; cửa hàng sẽ trao đổi mẫu thiết kế và báo giá cùng bạn.</p>
            <Link className="cr-create-button" to="/custom-request"><span aria-hidden="true">＋</span> Tạo yêu cầu đầu tiên</Link>
          </div>
        )}

        {!isLoading && !error && requests.length > 0 && filteredRequests.length === 0 && (
          <div className="cr-empty cr-empty-compact">
            <h2>Không tìm thấy yêu cầu phù hợp</h2>
            <p>Thử đổi từ khóa hoặc xóa bộ lọc để xem lại danh sách.</p>
            <button className="cr-reset-button" type="button" onClick={() => { setKeyword(''); setActiveStatus('all') }}>Xóa bộ lọc</button>
          </div>
        )}

        {!isLoading && !error && filteredRequests.length > 0 && (
          <div className="cr-request-list">
            {filteredRequests.map((request) => (
              <article className="cr-request-card" key={request.id}>
                <header className="cr-card-header">
                  <div className="cr-request-ident">
                    <span>MÃ YÊU CẦU</span>
                    <strong>{request.request_code || `YC-${request.id}`}</strong>
                    <time dateTime={request.created_at || undefined}>Gửi ngày {formatDate(request.created_at)}</time>
                  </div>
                  <span className={`cr-status ${getStatusTone(request.status)}`}>{request.status_label || 'Đang cập nhật'}</span>
                </header>
                <div className="cr-card-content">
                  <span className="cr-product-type">{request.product_type || 'Sản phẩm handmade'}</span>
                  <h2>{request.title || 'Yêu cầu đặt riêng'}</h2>
                  <span className="cr-quantity">Số lượng: {request.quantity || 1}</span>
                </div>
                <footer className="cr-card-footer">
                  <span>Shop sẽ cập nhật tiến độ tại trang chi tiết.</span>
                  <Link to={`/custom-requests/${request.id}`} aria-label={`Xem chi tiết ${request.request_code || 'yêu cầu'}`}>Xem chi tiết <span aria-hidden="true">→</span></Link>
                </footer>
              </article>
            ))}
          </div>
        )}
      </div>
    </main>
  )
}

export default MyCustomRequests
