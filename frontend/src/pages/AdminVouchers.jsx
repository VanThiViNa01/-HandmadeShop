/* oxlint-disable react(set-state-in-effect) */
import { useCallback, useEffect, useState } from 'react'
import api from '../services/api'
import './AdminVouchers.css'

const blankForm = {
  id: null, code: '', discount_type: 'percent', discount_value: '', max_discount_amount: '',
  min_order_amount: '0', starts_at: '', expires_at: '', usage_limit: '', is_active: true, is_public: false,
}
const formatCurrency = (value) => `${Number(value || 0).toLocaleString('vi-VN')}đ`
const toLocalInput = (value) => {
  if (!value) return ''
  const date = new Date(String(value).replace(' ', 'T'))
  if (Number.isNaN(date.getTime())) return ''
  const offset = date.getTimezoneOffset()
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16)
}

function AdminVouchers() {
  const [vouchers, setVouchers] = useState([])
  const [form, setForm] = useState(blankForm)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [publicVisibilityReady, setPublicVisibilityReady] = useState(false)

  const loadVouchers = useCallback(async () => {
    const response = await api.get('/vouchers')
    setVouchers(response.data.data || [])
    setPublicVisibilityReady(response.data.capabilities?.public_visibility === true)
  }, [])

  // oxlint-disable-next-line react(set-state-in-effect)
  useEffect(() => {
    loadVouchers().catch((requestError) => setError(requestError.response?.data?.message || 'Không thể tải mã giảm giá.'))
      .finally(() => setLoading(false))
  }, [loadVouchers])

  const updateForm = (event) => {
    const { name, value, type, checked } = event.target
    setForm((current) => ({ ...current, [name]: type === 'checkbox' ? checked : value }))
  }

  const startEdit = (voucher) => {
    setError('')
    setMessage('')
    setForm({
      id: voucher.id, code: voucher.code, discount_type: voucher.discount_type,
      discount_value: voucher.discount_value, max_discount_amount: voucher.max_discount_amount ?? '',
      min_order_amount: voucher.min_order_amount, starts_at: toLocalInput(voucher.starts_at),
      expires_at: toLocalInput(voucher.expires_at), usage_limit: voucher.usage_limit ?? '',
      is_active: Number(voucher.is_active) === 1,
      is_public: Number(voucher.is_public) === 1,
    })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setMessage('')
    if (new Date(form.expires_at) <= new Date(form.starts_at)) {
      setError('Thời điểm kết thúc phải sau thời điểm bắt đầu.')
      return
    }
    const payload = { ...form, code: form.code.trim().toUpperCase() }
    try {
      setSaving(true)
      if (form.id) await api.put(`/vouchers/${form.id}`, payload)
      else await api.post('/vouchers', payload)
      setMessage(form.id ? 'Đã cập nhật mã giảm giá.' : 'Đã tạo mã giảm giá.')
      setForm(blankForm)
      await loadVouchers()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể lưu mã giảm giá.')
    } finally { setSaving(false) }
  }

  const toggleActive = async (voucher) => {
    setError('')
    setMessage('')
    setBusyId(voucher.id)
    try {
      await api.patch(`/vouchers/${voucher.id}/status`, { is_active: Number(voucher.is_active) !== 1 })
      setMessage(`Đã ${Number(voucher.is_active) === 1 ? 'tắt' : 'bật'} mã ${voucher.code}.`)
      await loadVouchers()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể đổi trạng thái mã giảm giá.')
    } finally { setBusyId(null) }
  }

  return (
    <section className="admin-page admin-vouchers-page">
      <div className="admin-heading">
        <span className="section-eyebrow">Khuyến mãi</span>
        <h1>Mã giảm giá</h1>
        <p>Tạo và quản lý mã áp dụng cho sản phẩm bán sẵn tại Checkout.</p>
      </div>
      {error && <div className="alert alert-danger" role="alert">{error}</div>}
      {message && <div className="alert alert-success" role="status">{message}</div>}

      <form className="admin-voucher-form" onSubmit={submit}>
        <div className="admin-voucher-form__heading">
          <div><span className="section-eyebrow">THIẾT LẬP</span><h2>{form.id ? 'Chỉnh sửa mã' : 'Tạo mã giảm giá'}</h2></div>
          {form.id && <button type="button" className="admin-voucher-link" onClick={() => setForm(blankForm)}>Hủy chỉnh sửa</button>}
        </div>
        <div className="admin-voucher-fields">
          <label>Mã giảm giá<input name="code" value={form.code} onChange={updateForm} required maxLength={50} placeholder="VD: LENXINH" autoComplete="off" /></label>
          <label>Loại giảm<select name="discount_type" value={form.discount_type} onChange={updateForm}><option value="percent">Phần trăm</option><option value="fixed">Số tiền cố định</option></select></label>
          <label>{form.discount_type === 'percent' ? 'Phần trăm giảm' : 'Số tiền giảm'}<input name="discount_value" type="number" min="0.01" max={form.discount_type === 'percent' ? '100' : undefined} step="0.01" value={form.discount_value} onChange={updateForm} required /></label>
          <label>Giảm tối đa (không bắt buộc)<input name="max_discount_amount" type="number" min="0.01" step="0.01" value={form.max_discount_amount} onChange={updateForm} placeholder="Không giới hạn" /></label>
          <label>Đơn tối thiểu<input name="min_order_amount" type="number" min="0" step="0.01" value={form.min_order_amount} onChange={updateForm} required /></label>
          <label>Tổng lượt sử dụng<input name="usage_limit" type="number" min="1" step="1" value={form.usage_limit} onChange={updateForm} placeholder="Không giới hạn" /></label>
          <label>Bắt đầu<input name="starts_at" type="datetime-local" value={form.starts_at} onChange={updateForm} required /></label>
          <label>Kết thúc<input name="expires_at" type="datetime-local" value={form.expires_at} onChange={updateForm} required /></label>
          <label className="admin-voucher-active"><input name="is_active" type="checkbox" checked={form.is_active} onChange={updateForm} /> Đang bật</label>
          <label className={`admin-voucher-active admin-voucher-public ${!publicVisibilityReady ? 'is-disabled' : ''}`}>
            <input name="is_public" type="checkbox" checked={form.is_public} onChange={updateForm} disabled={!publicVisibilityReady} />
            Công khai cho khách
          </label>
        </div>
        {!publicVisibilityReady && <p className="admin-voucher-schema-note">Để công khai ưu đãi cho khách, cần cập nhật schema voucher trước. Các mã hiện tại vẫn được giữ riêng tư.</p>}
        <div className="admin-voucher-form__actions"><button className="btn btn-primary-custom" type="submit" disabled={saving}>{saving ? 'Đang lưu…' : form.id ? 'Lưu thay đổi' : 'Tạo mã'}</button></div>
      </form>

      <section className="admin-voucher-list" aria-labelledby="voucher-list-title">
        <div className="admin-voucher-list__heading"><div><span className="section-eyebrow">DANH SÁCH</span><h2 id="voucher-list-title">Mã đang quản lý</h2></div><span>{vouchers.length} mã</span></div>
        {loading ? <p className="admin-voucher-empty">Đang tải mã giảm giá…</p>
          : vouchers.length === 0 ? <p className="admin-voucher-empty">Chưa có mã giảm giá.</p>
            : <div className="admin-voucher-table-wrap"><table className="admin-voucher-table">
              <thead><tr><th>Mã</th><th>Mức giảm</th><th>Điều kiện</th><th>Lượt dùng</th><th>Hiệu lực</th><th>Hiển thị</th><th>Trạng thái</th><th></th></tr></thead>
              <tbody>{vouchers.map((voucher) => <tr key={voucher.id}>
                <td><strong>{voucher.code}</strong></td>
                <td>{voucher.discount_type === 'percent' ? `${Number(voucher.discount_value)}%${voucher.max_discount_amount ? ` · tối đa ${formatCurrency(voucher.max_discount_amount)}` : ''}` : formatCurrency(voucher.discount_value)}</td>
                <td>Từ {formatCurrency(voucher.min_order_amount)}</td>
                <td>{voucher.used_count}{voucher.usage_limit == null ? ' · không giới hạn' : ` / ${voucher.usage_limit}`}</td>
                <td>{new Date(voucher.starts_at).toLocaleDateString('vi-VN')} – {new Date(voucher.expires_at).toLocaleDateString('vi-VN')}</td>
                <td><span className={`admin-voucher-status ${Number(voucher.is_public) === 1 ? 'is-active' : ''}`}>{Number(voucher.is_public) === 1 ? 'Công khai' : 'Riêng tư'}</span></td>
                <td><span className={`admin-voucher-status ${Number(voucher.is_active) === 1 ? 'is-active' : ''}`}>{Number(voucher.is_active) === 1 ? 'Đang bật' : 'Đang tắt'}</span></td>
                <td className="admin-voucher-actions"><button type="button" onClick={() => startEdit(voucher)}>Sửa</button><button type="button" disabled={busyId === voucher.id} onClick={() => toggleActive(voucher)}>{Number(voucher.is_active) === 1 ? 'Tắt' : 'Bật'}</button></td>
              </tr>)}</tbody>
            </table></div>}
      </section>
    </section>
  )
}

export default AdminVouchers
