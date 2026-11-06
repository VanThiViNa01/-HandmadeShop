import { useEffect, useRef, useState } from 'react'
import api from '../services/api'
import { actionRequest, createActionClient } from '../services/handmadeActions'

export default function HandmadeV2Actions({ requestId, adminView = false, onChanged }) {
  const [detail, setDetail] = useState(null), [enabled, setEnabled] = useState(false), [error, setError] = useState('')
  const [busy, setBusy] = useState(false), [pending, setPending] = useState(false), [reason, setReason] = useState(''), [optionId, setOptionId] = useState('')
  const [form, setForm] = useState({ baseUnitPrice: '', additionalUnitCost: '', additionalCostNote: '', quantity: '', shippingFee: '', completionDays: '', note: '', expiresAt: '' })
  const client = useRef(null)
  const [orderEnabled, setOrderEnabled] = useState(false)
  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    async function load() {
      const mode = await api.get('/custom-requests/action-mode', { signal: controller.signal, timeout: 15000 })
      if (mode.data?.success !== true || mode.data.data?.enabled !== true) return
      const r = await api.get(`/custom-requests/v2/${requestId}/options`, { signal: controller.signal, timeout: 15000 })
      const d = r.data?.data
      if (!alive) return
      if (r.data?.success !== true || String(d?.requestId) !== String(requestId) || d.progress?.requiresReview !== false || !Number.isSafeInteger(d.revision)) throw Error('Chưa xác minh được dữ liệu thao tác V2.')
      const actor = JSON.parse(localStorage.getItem('user') || 'null')
      if (!actor?.id || (adminView ? actor.role !== 'admin' : actor.role !== 'customer')) throw Error('Vui lòng đăng nhập lại đúng vai trò.')
      client.current = createActionClient({ api, storage: sessionStorage, actorId: actor.id, requestId })
      setPending(Boolean(client.current.getPending())); setDetail(d); setEnabled(true)
      setOrderEnabled(mode.data.data.orderCreationEnabled === true)
    }
    load().catch(e => { if (alive && e.code !== 'ERR_CANCELED') setError(e.response?.data?.message || e.message) })
    return () => { alive = false; controller.abort() }
  }, [requestId, adminView])
  async function run(action, values) {
    if (busy || !enabled || !client.current) return
    setBusy(true); setError('')
    try {
      if (action === 'retry') await client.current.retry()
      else await client.current.run(actionRequest(action, detail, values, adminView))
      setPending(false); onChanged?.()
    } catch (e) { setPending(Boolean(client.current.getPending())); setError(e.response?.data?.code === 'STALE_REVISION' ? 'Yêu cầu đã thay đổi. Hãy đọc lại trạng thái trước khi thao tác.' : e.response?.data?.message || e.message) }
    finally { setBusy(false) }
  }
  if (!enabled || !detail || detail.progress?.requiresReview !== false || String(detail.requestId) !== String(requestId)) return error ? <p role="alert">{error}</p> : null
  const blocked = busy || pending
  const canChoose = !adminView && ['choosing_sample','shop_review','sample_rejected','shop_revision_requested'].includes(detail.phase)
  return <section className="order-detail-card handmade-v2-actions" aria-label="Thao tác Handmade V2 thử nghiệm">
    <h3>Handmade V2 — môi trường thử nghiệm</h3>
    <p>Mẫu DEMO là hình minh họa cố định, không phải ảnh AI thật. {orderEnabled ? 'Chấp nhận báo giá sẽ tạo đơn chờ đặt cọc; chưa ghi nhận thanh toán.' : 'Xác nhận báo giá chưa tạo đơn hàng hoặc thanh toán.'}</p>
    {error && <p role="alert">{error}</p>}
    {pending && <div className="alert alert-warning">Chưa rõ kết quả lần gửi trước. <button className="btn btn-outline-custom" type="button" disabled={busy} onClick={() => run('retry')}>Thử lại cùng thao tác</button></div>}
    {adminView && detail.phase === 'awaiting_samples' && <button className="btn btn-primary-custom" disabled={blocked} type="button" onClick={() => run('publish')}>Tạo 3 mẫu minh họa DEMO</button>}
    {canChoose && <>
      <form onSubmit={e => { e.preventDefault(); run('select', { optionId }) }}>
        <label className="form-label">Chọn mẫu hiện hành<select className="form-select" value={optionId} onChange={e => setOptionId(e.target.value)} required disabled={blocked}>
          <option value="">Chọn một mẫu</option>{detail.options.map(o => <option key={o.id} value={o.id}>{o.title}{o.id === detail.selectedOptionId ? ' — đã chọn' : ''}</option>)}
        </select></label><button className="btn btn-primary-custom" disabled={blocked || !optionId || optionId === detail.selectedOptionId}>Xác nhận chọn mẫu</button>
      </form>
      <form onSubmit={e => { e.preventDefault(); run('adjust', { reason }) }}><label className="form-label">Nội dung cần chỉnh sửa<textarea className="form-control" value={reason} onChange={e => setReason(e.target.value)} required maxLength={2000} disabled={blocked} /></label><button className="btn btn-outline-custom" disabled={blocked}>Gửi yêu cầu chỉnh sửa</button></form>
    </>}
    {adminView && detail.phase === 'shop_review' && <button className="btn btn-primary-custom" type="button" disabled={blocked || !detail.selectedOptionId} onClick={() => run('approve')}>Phê duyệt mẫu khách đã chọn #{detail.selectedOptionId}</button>}
    {adminView && detail.phase === 'shop_approved' && <form onSubmit={e => { e.preventDefault(); run('quote', form) }}>
      <h4>Gửi báo giá chính thức</h4>
      {[['baseUnitPrice','Giá gốc mỗi sản phẩm'],['additionalUnitCost','Phụ phí mỗi sản phẩm (nhập 0 nếu không có)'],['quantity','Số lượng'],['shippingFee','Phí vận chuyển (nhập 0 nếu miễn phí)'],['completionDays','Số ngày thực hiện']].map(([name,label]) => <label className="form-label d-block" key={name}>{label}<input className="form-control" name={name} type="number" min={['quantity','completionDays'].includes(name)?1:name==='baseUnitPrice'?'0.01':0} step={['quantity','completionDays'].includes(name)?1:'0.01'} value={form[name]} onChange={e => setForm(v => ({ ...v, [name]: e.target.value }))} required disabled={blocked} /></label>)}
      <label className="form-label d-block">Giải thích phụ phí<input className="form-control" value={form.additionalCostNote} onChange={e => setForm(v => ({ ...v, additionalCostNote: e.target.value }))} required={Number(form.additionalUnitCost)>0} maxLength={1000} disabled={blocked} /></label>
      <label className="form-label d-block">Ghi chú<textarea className="form-control" value={form.note} onChange={e => setForm(v => ({ ...v, note: e.target.value }))} maxLength={2000} disabled={blocked} /></label>
      <label className="form-label d-block">Hạn báo giá (giờ máy, có thể để trống)<input className="form-control" type="datetime-local" value={form.expiresAt} onChange={e => setForm(v => ({ ...v, expiresAt: e.target.value }))} disabled={blocked} /></label>
      <button className="btn btn-primary-custom" disabled={blocked}>Gửi báo giá</button>
    </form>}
    {!adminView && detail.phase === 'quote_sent' && detail.quotation && <>
      <button className="btn btn-primary-custom" type="button" disabled={blocked || !detail.quotation.canAccept} onClick={() => run('accept')}>{orderEnabled ? 'Chấp nhận báo giá và tạo đơn chờ cọc' : 'Chấp nhận báo giá (chưa tạo đơn)'}</button>
      <form onSubmit={e => { e.preventDefault(); run('reject', { reason }) }}><label className="form-label d-block">Lý do từ chối báo giá<textarea className="form-control" required maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} disabled={blocked} /></label><button className="btn btn-danger-soft" disabled={blocked}>Từ chối báo giá</button></form>
    </>}
    {!adminView && orderEnabled && detail.phase === 'quote_accepted' && <button className="btn btn-primary-custom" type="button" disabled={blocked} onClick={() => run('order')}>Tạo đơn từ báo giá đã chấp nhận</button>}
    {detail.phase === 'rejected' && <p>Đã từ chối báo giá; không tạo đơn hàng.</p>}
    {detail.phase === 'awaiting_deposit' && <p>Đơn hàng đang chờ đặt cọc. Chưa ghi nhận thanh toán.</p>}
  </section>
}
