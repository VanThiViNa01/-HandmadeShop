/* oxlint-disable react(set-state-in-effect) */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import api from '../services/api'
import './AdminVouchers.css'

const blankForm = { id: null, code: '', discount_type: 'percent', discount_value: '', max_discount_amount: '', min_order_amount: '0', starts_at: '', expires_at: '', usage_limit: '', customer_usage_limit: '', is_active: true, is_public: false }
const PAGE_SIZE = 10
const formatCurrency = (value) => `${Number(value || 0).toLocaleString('vi-VN')}đ`
const toLocalInput = (value) => {
  if (!value) return ''
  const date = new Date(String(value).replace(' ', 'T'))
  if (Number.isNaN(date.getTime())) return ''
  const offset = date.getTimezoneOffset()
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16)
}
const voucherState = (voucher, now) => {
  if (new Date(voucher.expires_at) <= now) return 'expired'
  if (Number(voucher.is_active) !== 1) return 'inactive'
  if (new Date(voucher.starts_at) > now) return 'upcoming'
  if (voucher.usage_limit != null && Number(voucher.used_count) >= Number(voucher.usage_limit)) return 'full'
  return 'active'
}
const stateLabels = { active: 'Đang hoạt động', inactive: 'Đang tắt', upcoming: 'Chưa bắt đầu', full: 'Hết lượt', expired: 'Hết hạn' }
const typeLabel = (voucher) => voucher.discount_type === 'percent'
  ? `Giảm ${Number(voucher.discount_value)}%`
  : voucher.discount_type === 'free_shipping'
    ? 'Miễn phí vận chuyển'
    : `Giảm ${formatCurrency(voucher.discount_value)}`

function VoucherIcon({ name, size = 18 }) {
  const shared = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
  if (name === 'tag') return <svg {...shared}><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V4h9l8.6 8.6a.6.6 0 0 1 0 .8Z"/><circle cx="7.5" cy="8" r="1"/></svg>
  if (name === 'check') return <svg {...shared}><path d="M20 7 10 17l-5-5"/><circle cx="12" cy="12" r="9"/></svg>
  if (name === 'clock') return <svg {...shared}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
  if (name === 'calendar') return <svg {...shared}><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>
  if (name === 'percent') return <svg {...shared}><circle cx="12" cy="12" r="9"/><path d="m8 16 8-8M8.5 8.5h.01M15.5 15.5h.01"/></svg>
  if (name === 'fixed') return <svg {...shared}><path d="M4 7.5h16v10H4zM8 12.5h8M8 10h.01M16 15h.01"/><path d="M7 7.5V5h10v2.5"/></svg>
  if (name === 'shipping') return <svg {...shared}><path d="M3 7h11v10H3zM14 10h4l3 3v4h-7z"/><circle cx="7.5" cy="18" r="1.5"/><circle cx="18" cy="18" r="1.5"/></svg>
  if (name === 'copy') return <svg {...shared}><rect x="8" y="8" width="11" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h2"/></svg>
  if (name === 'history') return <svg {...shared}><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/></svg>
  if (name === 'edit') return <svg {...shared}><path d="m4 16.5-.8 4.3 4.3-.8L19 8.5 15.5 5zM13.8 6.7l3.5 3.5"/></svg>
  return <svg {...shared}><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/></svg>
}

function AdminVouchers() {
  const [vouchers, setVouchers] = useState([])
  const [form, setForm] = useState(blankForm)
  const [formOpen, setFormOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [message, setMessage] = useState('')
  const [capabilities, setCapabilities] = useState({ public_visibility: false, customer_usage_limit: false, shipping_discount: false })
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')
  const [visibilityFilter, setVisibilityFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [menuId, setMenuId] = useState(null)
  const [historyId, setHistoryId] = useState(null)
  const [historyRows, setHistoryRows] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [copiedCode, setCopiedCode] = useState('')
  const formDialogRef = useRef(null)
  const historyDialogRef = useRef(null)
  const createButtonRef = useRef(null)

  const closeForm = useCallback(() => { setFormOpen(false); setForm(blankForm); setFieldErrors({}); setError('') }, [])

  const loadVouchers = useCallback(async () => {
    const response = await api.get('/vouchers')
    setVouchers(response.data.data || [])
    setCapabilities(response.data.capabilities || {})
  }, [])

  useEffect(() => {
    loadVouchers().catch((requestError) => setError(requestError.response?.data?.message || 'Không thể tải mã giảm giá.'))
      .finally(() => setLoading(false))
  }, [loadVouchers])

  useEffect(() => {
    const dialog = formOpen ? formDialogRef.current : historyId != null ? historyDialogRef.current : null
    if (!dialog) return undefined
    const previousFocus = document.activeElement
    const focusable = () => [...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
      .filter((element) => element.offsetParent !== null)
    requestAnimationFrame(() => (focusable()[0] || dialog).focus())
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (formOpen) closeForm()
        else setHistoryId(null)
      }
      if (event.key === 'Tab') {
        const items = focusable()
        if (!items.length) { event.preventDefault(); dialog.focus(); return }
        const first = items[0], last = items[items.length - 1]
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
  }, [formOpen, historyId, closeForm])

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const stats = useMemo(() => {
    const counts = vouchers.reduce((result, voucher) => {
      result[voucherState(voucher, now)] += 1
      return result
    }, { active: 0, inactive: 0, upcoming: 0, full: 0, expired: 0 })
    return { total: vouchers.length, ...counts }
  }, [vouchers, now])

  const filteredVouchers = useMemo(() => vouchers.filter((voucher) => {
    const state = voucherState(voucher, now)
    const query = search.trim().toLocaleLowerCase('vi-VN')
    const searchText = [voucher.code, voucher.name, voucher.description].filter(Boolean).join(' ').toLocaleLowerCase('vi-VN')
    return searchText.includes(query)
      && (statusFilter === 'all' || state === statusFilter)
      && (typeFilter === 'all' || voucher.discount_type === typeFilter)
      && (visibilityFilter === 'all' || (Number(voucher.is_public) === 1 ? 'public' : 'private') === visibilityFilter)
  }), [vouchers, search, statusFilter, typeFilter, visibilityFilter, now])
  const pageCount = Math.max(1, Math.ceil(filteredVouchers.length / PAGE_SIZE))
  const visiblePage = Math.min(page, pageCount)
  const pageVouchers = filteredVouchers.slice((visiblePage - 1) * PAGE_SIZE, visiblePage * PAGE_SIZE)

  useEffect(() => {
    if (menuId == null) return undefined
    const closeWhenOutside = (event) => {
      if (!event.target.closest?.('.admin-voucher-menu-cell')) setMenuId(null)
    }
    document.addEventListener('click', closeWhenOutside)
    return () => document.removeEventListener('click', closeWhenOutside)
  }, [menuId])

  const openCreate = () => { setForm(blankForm); setFieldErrors({}); setError(''); setMessage(''); setFormOpen(true) }
  const updateForm = (event) => {
    const { name, value, type, checked } = event.target
    setForm((current) => ({ ...current, [name]: type === 'checkbox' ? checked : value }))
    setFieldErrors((current) => ({ ...current, [name]: '' }))
  }

  const startEdit = (voucher) => {
    setMenuId(null); setError(''); setMessage(''); setFieldErrors({})
    setForm({ id: voucher.id, code: voucher.code, discount_type: voucher.discount_type, discount_value: voucher.discount_value,
      max_discount_amount: voucher.max_discount_amount ?? '', min_order_amount: voucher.min_order_amount,
      starts_at: toLocalInput(voucher.starts_at), expires_at: toLocalInput(voucher.expires_at),
      usage_limit: voucher.usage_limit ?? '', customer_usage_limit: voucher.customer_usage_limit ?? '',
      is_active: Number(voucher.is_active) === 1, is_public: Number(voucher.is_public) === 1 })
    setFormOpen(true)
  }

  const validateForm = () => {
    const nextErrors = {}
    if (!form.code.trim()) nextErrors.code = 'Vui lòng nhập mã giảm giá.'
    if (form.discount_type !== 'free_shipping' && (!form.discount_value || Number(form.discount_value) <= 0)) nextErrors.discount_value = 'Giá trị giảm phải lớn hơn 0.'
    if (form.discount_type === 'percent' && Number(form.discount_value) > 100) nextErrors.discount_value = 'Phần trăm giảm không được vượt quá 100%.'
    for (const field of ['max_discount_amount', 'min_order_amount', 'usage_limit', 'customer_usage_limit']) {
      const value = form[field]
      if (value !== '' && value != null && (!Number.isFinite(Number(value)) || Number(value) < (field === 'min_order_amount' ? 0 : 1))) {
        nextErrors[field] = field === 'min_order_amount' ? 'Giá trị tối thiểu không thể âm.' : 'Vui lòng nhập giá trị hợp lệ.'
      }
    }
    if (!form.starts_at) nextErrors.starts_at = 'Vui lòng chọn thời điểm bắt đầu.'
    if (!form.expires_at) nextErrors.expires_at = 'Vui lòng chọn thời điểm kết thúc.'
    if (form.starts_at && form.expires_at && new Date(form.expires_at) <= new Date(form.starts_at)) nextErrors.expires_at = 'Thời điểm kết thúc phải sau thời điểm bắt đầu.'
    setFieldErrors(nextErrors)
    return Object.keys(nextErrors).length === 0
  }

  const submit = async (event) => {
    event.preventDefault(); setError(''); setMessage('')
    if (!validateForm()) return
    const payload = { ...form, code: form.code.trim().toUpperCase(), discount_value: form.discount_type === 'free_shipping' ? '0' : form.discount_value }
    try {
      setSaving(true)
      if (form.id) await api.put(`/vouchers/${form.id}`, payload)
      else await api.post('/vouchers', payload)
      setMessage(form.id ? 'Đã cập nhật mã giảm giá.' : 'Đã tạo mã giảm giá.')
      closeForm(); setPage(1); await loadVouchers()
    } catch (requestError) { setError(requestError.response?.data?.message || 'Không thể lưu mã giảm giá.') }
    finally { setSaving(false) }
  }

  const toggleActive = async (voucher) => {
    setMenuId(null); setError(''); setMessage(''); setBusyId(voucher.id)
    try {
      await api.patch(`/vouchers/${voucher.id}/status`, { is_active: Number(voucher.is_active) !== 1 })
      setMessage(`Đã ${Number(voucher.is_active) === 1 ? 'tắt' : 'bật'} mã ${voucher.code}.`); await loadVouchers()
    } catch (requestError) { setError(requestError.response?.data?.message || 'Không thể đổi trạng thái mã giảm giá.') }
    finally { setBusyId(null) }
  }

  const openHistory = async (voucher) => {
    setMenuId(null); setHistoryId(voucher.id); setHistoryRows([]); setHistoryError(''); setHistoryLoading(true)
    try { const response = await api.get(`/vouchers/${voucher.id}/usage`); setHistoryRows(response.data.data || []) }
    catch (requestError) { setHistoryError(requestError.response?.data?.message || 'Không thể tải lịch sử sử dụng.') }
    finally { setHistoryLoading(false) }
  }

  const copyCode = async (code) => {
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(code); setMenuId(null); window.setTimeout(() => setCopiedCode(''), 1800)
    } catch { setError('Không thể sao chép mã trên trình duyệt này.') }
  }

  const resetFilters = () => { setSearch(''); setStatusFilter('all'); setTypeFilter('all'); setVisibilityFilter('all'); setPage(1) }
  const changeFilter = (setter) => (event) => { setter(event.target.value); setPage(1) }

  return (
    <section className="admin-page admin-vouchers-page">
      <header className="admin-voucher-page-heading">
        <div className="admin-voucher-heading-copy">
          <nav className="admin-voucher-breadcrumb" aria-label="Đường dẫn"><span>Quản trị</span><i>/</i><span>Khuyến mãi</span><i>/</i><strong>Voucher</strong></nav>
          <h1>Quản lý voucher</h1><p>Tạo và quản lý chương trình ưu đãi dành cho khách hàng.</p>
        </div>
        <button ref={createButtonRef} className="admin-voucher-primary" type="button" onClick={openCreate}><span aria-hidden="true">＋</span> Tạo voucher</button>
      </header>
      {error && !formOpen && <div className="admin-voucher-toast is-error" role="alert">{error}</div>}
      {message && <div className="admin-voucher-toast" role="status">{message}</div>}
      {copiedCode && <div className="admin-voucher-copy-toast" role="status">Đã sao chép mã {copiedCode}</div>}

      <div className="admin-voucher-stats" aria-label="Thống kê mã giảm giá">
        {[['Tổng số voucher', stats.total, 'tag'], ['Đang hoạt động', stats.active, 'check'], ['Sắp diễn ra', stats.upcoming, 'clock'], ['Đã hết hạn', stats.expired, 'calendar']].map(([label, value, icon]) => (
          <article className="admin-voucher-stat" key={label}><span className={`admin-voucher-stat__icon is-${icon}`} aria-hidden="true"><VoucherIcon name={icon} size={20}/></span><div><span>{label}</span><strong>{Number(value).toLocaleString('vi-VN')}</strong></div></article>
        ))}
      </div>

      <section className="admin-voucher-list" aria-labelledby="voucher-list-title">
        <div className="admin-voucher-list__heading"><div><h2 id="voucher-list-title">Danh sách voucher</h2><p>{filteredVouchers.length} voucher phù hợp</p></div>{(search || statusFilter !== 'all' || typeFilter !== 'all' || visibilityFilter !== 'all') && <button type="button" className="admin-voucher-reset" onClick={resetFilters}>Đặt lại bộ lọc</button>}</div>
        <div className="admin-voucher-filters">
          <label className="admin-voucher-search"><span aria-hidden="true">⌕</span><input aria-label="Tìm theo mã voucher" value={search} onChange={changeFilter(setSearch)} placeholder="Tìm theo mã voucher" /></label>
          <select aria-label="Lọc trạng thái" value={statusFilter} onChange={changeFilter(setStatusFilter)}><option value="all">Mọi trạng thái</option><option value="active">Đang hoạt động</option><option value="inactive">Đang tắt</option><option value="upcoming">Chưa bắt đầu</option><option value="full">Hết lượt</option><option value="expired">Hết hạn</option></select>
          <select aria-label="Lọc loại giảm" value={typeFilter} onChange={changeFilter(setTypeFilter)}><option value="all">Mọi loại ưu đãi</option><option value="percent">Phần trăm</option><option value="fixed">Số tiền cố định</option><option value="free_shipping">Miễn phí vận chuyển</option></select>
          <select aria-label="Lọc phạm vi" value={visibilityFilter} onChange={changeFilter(setVisibilityFilter)}><option value="all">Mọi phạm vi</option><option value="public">Công khai</option><option value="private">Riêng tư</option></select>
        </div>
        {loading ? <div className="admin-voucher-loading" role="status"><span className="admin-voucher-spinner"/>Đang tải mã giảm giá…</div>
          : vouchers.length === 0 ? <div className="admin-voucher-empty"><span aria-hidden="true">％</span><strong>Chưa có mã giảm giá</strong><p>Tạo mã đầu tiên để bắt đầu quản lý ưu đãi.</p><button type="button" onClick={openCreate}>Tạo mã mới</button></div>
            : filteredVouchers.length === 0 ? <div className="admin-voucher-empty is-filtered"><strong>Không tìm thấy mã phù hợp</strong><p>Thử đổi từ khóa hoặc bộ lọc.</p><button type="button" onClick={resetFilters}>Xóa bộ lọc</button></div>
              : <div className="admin-voucher-table-wrap"><table className="admin-voucher-table">
                <thead><tr><th>Voucher</th><th>Ưu đãi</th><th>Lượt sử dụng</th><th>Thời hạn</th><th>Trạng thái</th><th><span className="visually-hidden">Thao tác</span></th></tr></thead>
                <tbody>{pageVouchers.map((voucher) => {
                  const state = voucherState(voucher, now)
                  const percent = voucher.usage_limit != null ? Number(voucher.usage_limit) === 0 ? 100 : Math.min(100, Math.round(Number(voucher.used_count || 0) / Number(voucher.usage_limit) * 100)) : 0
                  return <tr key={voucher.id}>
                      <td data-label="Voucher"><div className="admin-voucher-identity"><div className="admin-voucher-code"><strong>{voucher.code}</strong><button type="button" aria-label={`Sao chép mã ${voucher.code}`} title="Sao chép mã" onClick={() => copyCode(voucher.code)}><VoucherIcon name="copy" size={15}/></button></div><span className={`admin-voucher-scope ${Number(voucher.is_public) === 1 ? 'is-public' : ''}`}>{Number(voucher.is_public) === 1 ? 'Công khai' : 'Riêng tư'}</span></div></td>
                      <td data-label="Ưu đãi"><div className="admin-voucher-offer"><span className={`admin-voucher-discount is-${voucher.discount_type}`}>{typeLabel(voucher)}</span>{Number(voucher.max_discount_amount) > 0 && <span className="admin-voucher-cell-note">Giảm tối đa {formatCurrency(voucher.max_discount_amount)}</span>}<span className="admin-voucher-cell-note">Đơn tối thiểu {formatCurrency(voucher.min_order_amount)}</span></div></td>
                      <td data-label="Lượt sử dụng"><div className="admin-voucher-usage"><span>{Number(voucher.used_count || 0).toLocaleString('vi-VN')} <i>/ {voucher.usage_limit == null ? 'Không giới hạn' : Number(voucher.usage_limit).toLocaleString('vi-VN')}</i></span>{voucher.usage_limit != null && <div className="admin-voucher-progress" role="progressbar" aria-label={`Đã dùng ${percent}% lượt`} aria-valuenow={percent} aria-valuemin="0" aria-valuemax="100"><span style={{ width: `${percent}%` }}/></div>}<span className="admin-voucher-cell-note">Mỗi khách: {voucher.customer_usage_limit == null ? 'Không giới hạn' : `${voucher.customer_usage_limit} lượt`}</span></div></td>
                      <td data-label="Thời hạn"><div className="admin-voucher-dates"><span><i>Bắt đầu</i>{new Date(voucher.starts_at).toLocaleDateString('vi-VN')}</span><span><i>Kết thúc</i>{new Date(voucher.expires_at).toLocaleDateString('vi-VN')}</span></div></td>
                      <td data-label="Trạng thái"><span className={`admin-voucher-status is-${state}`}>{stateLabels[state]}</span></td>
                      <td className="admin-voucher-menu-cell"><button type="button" className="admin-voucher-menu-trigger" aria-label={`Thao tác với mã ${voucher.code}`} aria-haspopup="menu" aria-expanded={menuId === voucher.id} onClick={() => setMenuId(menuId === voucher.id ? null : voucher.id)}><VoucherIcon name="more"/></button>
                        {menuId === voucher.id && <div className="admin-voucher-menu" role="menu"><button role="menuitem" type="button" onClick={() => startEdit(voucher)}><VoucherIcon name="edit" size={16}/> Chỉnh sửa</button><button role="menuitem" type="button" onClick={() => toggleActive(voucher)} disabled={busyId === voucher.id}><span aria-hidden="true">{Number(voucher.is_active) === 1 ? 'Ⅱ' : '✓'}</span> {Number(voucher.is_active) === 1 ? 'Tắt mã' : 'Bật mã'}</button><button role="menuitem" type="button" onClick={() => copyCode(voucher.code)}><VoucherIcon name="copy" size={16}/> Sao chép mã</button><button role="menuitem" type="button" onClick={() => openHistory(voucher)}><VoucherIcon name="history" size={16}/> Lịch sử sử dụng</button></div>}
                      </td>
                    </tr>
                })}</tbody>
              </table></div>}
        {!loading && filteredVouchers.length > PAGE_SIZE && <nav className="admin-voucher-pagination" aria-label="Phân trang mã giảm giá"><span>Trang {visiblePage} / {pageCount}</span><div><button type="button" disabled={visiblePage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Trước</button><button type="button" disabled={visiblePage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>Tiếp</button></div></nav>}
      </section>

      {formOpen && <div className="admin-voucher-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeForm() }}>
        <section ref={formDialogRef} className="admin-voucher-modal" role="dialog" aria-modal="true" aria-labelledby="voucher-form-title" tabIndex={-1}>
          <header className="admin-voucher-modal__header"><div><span className="section-eyebrow">ƯU ĐÃI</span><h2 id="voucher-form-title">{form.id ? 'Chỉnh sửa mã' : 'Tạo mã giảm giá'}</h2><p>Thiết lập ưu đãi áp dụng cho đơn hàng sản phẩm bán sẵn.</p></div><button type="button" className="admin-voucher-modal__close" aria-label="Đóng biểu mẫu" onClick={closeForm}>×</button></header>
          <form className="admin-voucher-modal__form" onSubmit={submit} noValidate>
            {error && <div className="admin-voucher-form-error" role="alert">{error}</div>}
            <div className="admin-voucher-modal__body">
              <section className="admin-voucher-form-group"><div className="admin-voucher-form-group__heading"><span>01</span><div><h3>Thông tin ưu đãi</h3><p>Chọn mã và cách áp dụng giảm giá.</p></div></div>
                <label className={`admin-voucher-field ${fieldErrors.code ? 'has-error' : ''}`}>Mã giảm giá<input name="code" value={form.code} onChange={updateForm} required maxLength={50} placeholder="Ví dụ: LENXINH" autoComplete="off" aria-invalid={Boolean(fieldErrors.code)} aria-describedby={fieldErrors.code ? 'voucher-code-error' : undefined}/>{fieldErrors.code && <small id="voucher-code-error">{fieldErrors.code}</small>}</label>
                <fieldset className="admin-voucher-type-picker"><legend>Loại ưu đãi</legend><div className="admin-voucher-type-options">
                  {[
                    { value:'percent', label:'Phần trăm', icon:'percent', detail:'Giảm theo giá trị đơn' },
                    { value:'fixed', label:'Số tiền cố định', icon:'fixed', detail:'Trừ trực tiếp vào tiền hàng' },
                    { value:'free_shipping', label:'Miễn phí vận chuyển', icon:'shipping', detail:'Giảm trong phạm vi phí ship', disabled:!capabilities.shipping_discount },
                  ].map((option) => <label key={option.value} className={`admin-voucher-type-option ${form.discount_type === option.value ? 'is-selected' : ''} ${option.disabled ? 'is-disabled' : ''}`}><input type="radio" name="discount_type" value={option.value} checked={form.discount_type === option.value} onChange={updateForm} disabled={option.disabled}/><VoucherIcon name={option.icon} size={20}/><span><strong>{option.label}</strong><small>{option.disabled ? 'Cần cập nhật dữ liệu voucher' : option.detail}</small></span></label>)}
                </div></fieldset>
                <div className="admin-voucher-form-row">
                  <label className={`admin-voucher-field ${fieldErrors.discount_value ? 'has-error' : ''}`}>{form.discount_type === 'percent' ? 'Phần trăm giảm' : form.discount_type === 'fixed' ? 'Số tiền giảm' : 'Giảm phí vận chuyển'}<div className="admin-voucher-input-suffix"><input name="discount_value" type="number" min={form.discount_type === 'free_shipping' ? '0' : '0.01'} max={form.discount_type === 'percent' ? '100' : undefined} step="0.01" value={form.discount_type === 'free_shipping' ? '0' : form.discount_value} onChange={updateForm} disabled={form.discount_type === 'free_shipping'} aria-invalid={Boolean(fieldErrors.discount_value)}/><span>{form.discount_type === 'percent' ? '%' : '₫'}</span></div>{fieldErrors.discount_value && <small>{fieldErrors.discount_value}</small>}{form.discount_type !== 'free_shipping' && form.discount_value && <em>{form.discount_type === 'percent' ? `Giảm ${form.discount_value}% trên tiền hàng` : `Tương đương ${formatCurrency(form.discount_value)}`}</em>}</label>
                  <label className={`admin-voucher-field ${fieldErrors.max_discount_amount ? 'has-error' : ''}`}>Mức giảm tối đa <span className="admin-voucher-optional">Không bắt buộc</span><div className="admin-voucher-input-suffix"><input name="max_discount_amount" type="number" min="0.01" step="0.01" value={form.max_discount_amount} onChange={updateForm} placeholder="Không giới hạn"/><span>₫</span></div>{form.max_discount_amount && <em>{formatCurrency(form.max_discount_amount)}</em>}{fieldErrors.max_discount_amount && <small>{fieldErrors.max_discount_amount}</small>}</label>
                </div>
              </section>

              <section className="admin-voucher-form-group"><div className="admin-voucher-form-group__heading"><span>02</span><div><h3>Điều kiện sử dụng</h3><p>Thiết lập giá trị đơn và giới hạn lượt dùng.</p></div></div>
                <div className="admin-voucher-form-row">
                  <label className={`admin-voucher-field ${fieldErrors.min_order_amount ? 'has-error' : ''}`}>Giá trị đơn tối thiểu<div className="admin-voucher-input-suffix"><input name="min_order_amount" type="number" min="0" step="0.01" value={form.min_order_amount} onChange={updateForm} required/><span>₫</span></div><em>{formatCurrency(form.min_order_amount)}</em>{fieldErrors.min_order_amount && <small>{fieldErrors.min_order_amount}</small>}</label>
                  <label className={`admin-voucher-field ${fieldErrors.usage_limit ? 'has-error' : ''}`}>Tổng lượt sử dụng <span className="admin-voucher-optional">Để trống nếu không giới hạn</span><input name="usage_limit" type="number" min="1" step="1" value={form.usage_limit} onChange={updateForm} placeholder="Không giới hạn"/>{fieldErrors.usage_limit && <small>{fieldErrors.usage_limit}</small>}</label>
                  <label className={`admin-voucher-field ${fieldErrors.customer_usage_limit ? 'has-error' : ''}`}>Lượt dùng mỗi khách <span className="admin-voucher-optional">Để trống nếu không giới hạn</span><input name="customer_usage_limit" type="number" min="1" step="1" value={form.customer_usage_limit} onChange={updateForm} placeholder={capabilities.customer_usage_limit ? 'Không giới hạn' : 'Cần cập nhật dữ liệu'} disabled={!capabilities.customer_usage_limit}/>{fieldErrors.customer_usage_limit && <small>{fieldErrors.customer_usage_limit}</small>}</label>
                </div>
                <div className="admin-voucher-switches"><label className={`admin-voucher-switch ${!capabilities.public_visibility ? 'is-disabled' : ''}`}><input name="is_public" type="checkbox" checked={form.is_public} onChange={updateForm} disabled={!capabilities.public_visibility}/><span className="admin-voucher-switch__track"/><span><strong>Hiển thị công khai</strong><small>{capabilities.public_visibility ? 'Khách có thể chọn mã trong Checkout.' : 'Cần cập nhật dữ liệu để bật tùy chọn này.'}</small></span></label><label className="admin-voucher-switch"><input name="is_active" type="checkbox" checked={form.is_active} onChange={updateForm}/><span className="admin-voucher-switch__track"/><span><strong>Mã đang hoạt động</strong><small>Tắt mã để tạm ngừng áp dụng.</small></span></label></div>
              </section>

              <section className="admin-voucher-form-group"><div className="admin-voucher-form-group__heading"><span>03</span><div><h3>Thời gian hiệu lực</h3><p>Mã chỉ dùng được trong khoảng thời gian đã chọn.</p></div></div>
                <div className="admin-voucher-form-row">
                  <label className={`admin-voucher-field ${fieldErrors.starts_at ? 'has-error' : ''}`}>Bắt đầu<input name="starts_at" type="datetime-local" value={form.starts_at} onChange={updateForm} required/>{fieldErrors.starts_at && <small>{fieldErrors.starts_at}</small>}</label>
                  <label className={`admin-voucher-field ${fieldErrors.expires_at ? 'has-error' : ''}`}>Kết thúc<input name="expires_at" type="datetime-local" value={form.expires_at} onChange={updateForm} required/>{fieldErrors.expires_at && <small>{fieldErrors.expires_at}</small>}</label>
                </div>
              </section>
            </div>
            <footer className="admin-voucher-modal__footer"><button type="button" className="admin-voucher-secondary" onClick={closeForm}>Hủy bỏ</button><button type="submit" className="admin-voucher-primary" disabled={saving}>{saving ? 'Đang lưu…' : form.id ? 'Lưu thay đổi' : 'Tạo mã'}</button></footer>
          </form>
        </section>
      </div>}

      {historyId != null && <div className="admin-voucher-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setHistoryId(null) }}><section ref={historyDialogRef} className="admin-voucher-history-modal" role="dialog" aria-modal="true" aria-labelledby="voucher-history-title" tabIndex={-1}>
        <header className="admin-voucher-modal__header"><div><span className="section-eyebrow">MÃ GIẢM GIÁ</span><h2 id="voucher-history-title">Lịch sử sử dụng</h2><p>{vouchers.find((voucher) => voucher.id === historyId)?.code || ''}</p></div><button type="button" className="admin-voucher-modal__close" aria-label="Đóng lịch sử" onClick={() => setHistoryId(null)}>×</button></header>
        <div className="admin-voucher-history-modal__body">{historyLoading ? <div className="admin-voucher-loading"><span className="admin-voucher-spinner"/>Đang tải lịch sử…</div> : historyError ? <div className="admin-voucher-form-error" role="alert">{historyError}</div> : historyRows.length === 0 ? <div className="admin-voucher-empty"><strong>Chưa có lượt sử dụng</strong><p>Lịch sử đơn hàng áp dụng mã sẽ hiển thị tại đây.</p></div> : <div className="admin-voucher-history-table-wrap"><table className="admin-voucher-table admin-voucher-history-table"><thead><tr><th>Đơn hàng</th><th>Khách hàng</th><th>Thời điểm</th><th>Số tiền giảm</th><th>Trạng thái đơn</th></tr></thead><tbody>{historyRows.map((row) => <tr key={row.order_id}><td><strong>{row.order_code}</strong></td><td>{row.customer_name || '—'}</td><td>{new Date(row.created_at).toLocaleString('vi-VN')}</td><td>{formatCurrency(row.discount_amount)}</td><td><span className={`admin-voucher-status is-${row.order_status === 'cancelled' ? 'expired' : 'active'}`}>{row.order_status}{row.payment_status ? ` · ${row.payment_status}` : ''}</span></td></tr>)}</tbody></table></div>}</div>
        <footer className="admin-voucher-modal__footer"><button type="button" className="admin-voucher-secondary" onClick={() => setHistoryId(null)}>Đóng</button></footer>
      </section></div>}
    </section>
  )
}

export default AdminVouchers
