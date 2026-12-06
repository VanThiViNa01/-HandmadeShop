import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import './MyCustomRequests.css'

const API_ORIGIN = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace('/api', '')

const statusGroups = {
  active: ['pending', 'accepted', 'discussing', 'designing', 'revision_requested', 'design_approved', 'quotation_adjustment_requested'],
  waiting: ['need_more_info', 'waiting_design_approval', 'waiting_quotation', 'quotation_confirmed'],
  completed: ['converted_to_order'],
  cancelled: ['rejected', 'cancelled'],
}

const statusFilters = [
  { value: 'all', label: 'Tất cả' },
  { value: 'active', label: 'Đang xử lý' },
  { value: 'waiting', label: 'Chờ bạn phản hồi' },
  { value: 'completed', label: 'Hoàn thành' },
  { value: 'cancelled', label: 'Đã hủy / từ chối' },
]

const getStatusTone = (status) => {
  if (['rejected', 'cancelled'].includes(status)) return 'is-cancelled'
  if (status === 'converted_to_order') return 'is-complete'
  if (['accepted', 'design_approved', 'quotation_confirmed'].includes(status)) return 'is-confirmed'
  if (['pending', 'need_more_info'].includes(status)) return 'is-pending'
  return 'is-active'
}

const getRequestPhase = (status) => {
  if (status === 'quotation_confirmed') return 3
  if (status === 'converted_to_order') return 3
  if (['waiting_design_approval', 'waiting_quotation'].includes(status)) return 2
  if (['accepted', 'discussing', 'designing', 'revision_requested', 'design_approved', 'quotation_adjustment_requested'].includes(status)) return 1
  return 0
}

const formatDate = (value) => {
  if (!value) return 'Ngày chưa cập nhật'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Ngày chưa cập nhật'
  return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)
}

const formatCurrency = (value) => value !== null && value !== undefined && value !== ''
  ? `${Number(value).toLocaleString('vi-VN')}đ`
  : ''

const getImageSrc = (url) => url?.startsWith('http') ? url : `${API_ORIGIN}${url || ''}`

const matchesFilter = (request, filter) => filter === 'all'
  || statusGroups[filter]?.includes(request.status)

function RequestProgress({ status }) {
  if (['converted_to_order', 'rejected', 'cancelled'].includes(status)) return null
  const currentPhase = getRequestPhase(status)
  const steps = ['Gửi yêu cầu', 'Thiết kế và báo giá', 'Xác nhận', 'Tạo đơn hàng']

  return (
    <ol className="cr-progress" aria-label={`Tiến trình yêu cầu, bước ${currentPhase + 1} trên 4`}>
      {steps.map((step, index) => (
        <li className={`${index < currentPhase ? 'is-done' : ''} ${index === currentPhase ? 'is-current' : ''}`} key={step}>
          <span className="cr-progress-dot" aria-hidden="true">{index < currentPhase ? '✓' : index + 1}</span>
          <span className="cr-progress-label">{step}</span>
        </li>
      ))}
    </ol>
  )
}

function RequestThumbnail({ imageUrl, requestCode, requestId }) {
  const [failed, setFailed] = useState(false)
  const source = imageUrl ? getImageSrc(imageUrl) : ''

  return (
    <Link className="cr-thumb" to={`/custom-requests/${requestId}`} aria-label={`Mở yêu cầu ${requestCode}`}>
      {source && !failed
        ? <img src={source} alt="Ảnh tham khảo cho yêu cầu handmade" loading="lazy" decoding="async" onError={() => setFailed(true)} />
        : <span className="cr-thumb-mark" aria-hidden="true">✦</span>}
    </Link>
  )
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

  const sortedRequests = useMemo(() => [...requests].sort((left, right) => {
    const leftDate = new Date(left.created_at || 0).getTime() || 0
    const rightDate = new Date(right.created_at || 0).getTime() || 0
    return rightDate - leftDate
  }), [requests])

  const filteredRequests = useMemo(() => {
    const searchText = keyword.trim().toLocaleLowerCase('vi')
    return sortedRequests.filter((request) => {
      const searchableText = `${request.request_code || ''} ${request.title || ''} ${request.product_type || ''}`.toLocaleLowerCase('vi')
      return matchesFilter(request, activeStatus) && (!searchText || searchableText.includes(searchText))
    })
  }, [activeStatus, keyword, sortedRequests])

  const counts = useMemo(() => ({
    all: requests.length,
    active: requests.filter((request) => statusGroups.active.includes(request.status)).length,
    waiting: requests.filter((request) => statusGroups.waiting.includes(request.status)).length,
    completed: requests.filter((request) => statusGroups.completed.includes(request.status)).length,
    cancelled: requests.filter((request) => statusGroups.cancelled.includes(request.status)).length,
  }), [requests])

  const retry = () => {
    setError('')
    setReloadKey((value) => value + 1)
  }

  return (
    <main className="customer-requests-page">
      <div className="cr-container">
        <nav className="cr-breadcrumb" aria-label="Điều hướng">
          <Link to="/">Trang chủ</Link><span aria-hidden="true">/</span><span aria-current="page">Yêu cầu của tôi</span>
        </nav>

        <header className="cr-heading">
          <div className="cr-heading-copy">
            <h1>Yêu cầu của tôi</h1>
            <p>Theo dõi những sản phẩm được làm riêng cho bạn.</p>
          </div>
        </header>

        <section className="cr-stats" aria-label="Tóm tắt yêu cầu">
          <div className="cr-stat cr-stat-total">
            <span className="cr-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 4.5h8M9 3h6a1 1 0 0 1 1 1v2H8V4a1 1 0 0 1 1-1Z"/><path d="M7 5.5H5.5A1.5 1.5 0 0 0 4 7v13h16V7a1.5 1.5 0 0 0-1.5-1.5H17M8 11h8M8 15h8"/></svg></span>
            <strong>{error || (isLoading && requests.length === 0) ? '—' : counts.all}</strong><span>Tổng yêu cầu</span>
          </div>
          <div className="cr-stat cr-stat-active">
            <span className="cr-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9 2h6M12 2v3"/></svg></span>
            <strong>{error || (isLoading && requests.length === 0) ? '—' : counts.active}</strong><span>Đang xử lý</span>
          </div>
          <div className="cr-stat cr-stat-waiting">
            <span className="cr-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.7 8.7 0 0 1-3.5-.7L4 20l1.4-3.6A7.2 7.2 0 0 1 4 12c0-4.1 3.6-7.5 8-7.5s8 3.1 8 7Z"/><path d="M8 12h.01M12 12h.01M16 12h.01"/></svg></span>
            <strong>{error || (isLoading && requests.length === 0) ? '—' : counts.waiting}</strong><span>Chờ bạn phản hồi</span>
          </div>
          <div className="cr-stat cr-stat-completed">
            <span className="cr-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8 12.2 2.6 2.6 5.5-5.7"/></svg></span>
            <strong>{error || (isLoading && requests.length === 0) ? '—' : counts.completed}</strong><span>Hoàn thành</span>
          </div>
        </section>

        {!isLoading && !error && requests.length > 0 && (
          <section className="cr-toolbar" aria-label="Tìm kiếm và lọc yêu cầu">
            <label className="cr-search">
              <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></svg>
              <input type="search" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="Tìm mã yêu cầu hoặc sản phẩm" aria-label="Tìm yêu cầu" />
              {keyword && <button type="button" onClick={() => setKeyword('')} aria-label="Xóa từ khóa">×</button>}
            </label>
            <label className="cr-filter-select">
              <span>Lọc trạng thái</span>
              <select value={activeStatus} onChange={(event) => setActiveStatus(event.target.value)} aria-label="Lọc yêu cầu theo trạng thái">
                {statusFilters.map((filter) => (
                  <option value={filter.value} key={filter.value}>{filter.label} ({counts[filter.value]})</option>
                ))}
              </select>
            </label>
            <Link className="cr-create-button" to="/custom-request"><span aria-hidden="true">＋</span> Đặt làm mới</Link>
          </section>
        )}

        {isLoading && <div className="cr-request-list cr-skeleton-list" role="status" aria-label="Đang tải yêu cầu" aria-busy="true">
          {[0, 1, 2].map((item) => <div className="cr-skeleton" key={item}><i /><div><i /><i /></div><i /></div>)}
        </div>}

        {error && <div className="cr-error" role="alert"><div><strong>Chưa thể tải danh sách</strong><span>{error}</span></div><button type="button" onClick={retry}>Thử lại</button></div>}

        {!isLoading && !error && requests.length === 0 && (
          <div className="cr-empty">
            <span className="cr-empty-mark" aria-hidden="true">✦</span>
            <h2>Bạn chưa có yêu cầu đặt làm nào.</h2>
            <p>Chia sẻ ý tưởng của bạn để cửa hàng cùng bạn tạo nên một món đồ handmade riêng.</p>
            <Link className="cr-create-button" to="/custom-request">Tạo yêu cầu đầu tiên <span aria-hidden="true">→</span></Link>
          </div>
        )}

        {!isLoading && !error && requests.length > 0 && filteredRequests.length === 0 && (
          <div className="cr-empty cr-empty-compact">
            <h2>Không tìm thấy yêu cầu phù hợp</h2>
            <p>Thử đổi từ khóa hoặc bộ lọc để xem lại danh sách.</p>
            <button className="cr-reset-button" type="button" onClick={() => { setKeyword(''); setActiveStatus('all') }}>Xóa bộ lọc</button>
          </div>
        )}

        {!isLoading && !error && filteredRequests.length > 0 && (
          <section className="cr-list-shell" aria-label="Danh sách yêu cầu đặt làm">
            {filteredRequests.map((request) => {
              const imageUrl = request.images?.[0]?.image_url
                || request.latest_design?.image_url
                || request.design_sample?.image_url
              const quoteAmount = request.quotation?.total_amount ?? request.quotation_total
              const isTerminal = ['converted_to_order', 'rejected', 'cancelled'].includes(request.status)

              return (
                <article className="cr-request-row" key={request.id}>
                  <header className="cr-card-header">
                    <div className="cr-request-ident">
                      <strong>{request.request_code || `YC-${request.id}`}</strong>
                      <time dateTime={request.created_at || undefined}>Gửi ngày {formatDate(request.created_at)}</time>
                    </div>
                    <div className="cr-badges">
                      <span className={`cr-status ${getStatusTone(request.status)}`}>{request.status_label || 'Đang cập nhật'}</span>
                    </div>
                  </header>

                  <div className="cr-card-content">
                    <div className="cr-request-content">
                      <div className="cr-request-product">
                        <RequestThumbnail imageUrl={imageUrl} requestCode={request.request_code || request.id} requestId={request.id} />
                        <div className="cr-request-main">
                          <h2>{request.title || request.product_type || 'Yêu cầu đặt làm handmade'}</h2>
                          <p className="cr-request-subline">{request.product_type || 'Sản phẩm handmade'} <span aria-hidden="true">·</span> Số lượng {request.quantity || 1}</p>
                          {request.updated_at && request.updated_at !== request.created_at && <p className="cr-updated">Cập nhật gần nhất {formatDate(request.updated_at)}</p>}
                        </div>
                      </div>
                      {!isTerminal && <RequestProgress status={request.status} />}
                    </div>
                    <aside className={`cr-request-summary${quoteAmount !== null && quoteAmount !== undefined ? ' is-quote' : ''}`}>
                      {quoteAmount !== null && quoteAmount !== undefined && <div className="cr-request-amount"><span>Báo giá</span><strong>{formatCurrency(quoteAmount)}</strong></div>}
                      <Link className="cr-detail-button" to={`/custom-requests/${request.id}`}>Xem chi tiết<span aria-hidden="true">→</span></Link>
                    </aside>
                  </div>
                </article>
              )
            })}
          </section>
        )}
      </div>
    </main>
  )
}

export default MyCustomRequests
