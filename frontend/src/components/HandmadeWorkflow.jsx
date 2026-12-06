import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'
import './HandmadeWorkflow.css'
import { usesCombinedWorkflow, permitsLegacyControls } from '../utils/handmadeMode'

const currency = (value) => `${Number(value || 0).toLocaleString('vi-VN')}đ`
const formatDateTime = (value) => value ? new Date(value).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Chưa có'
const closedStatuses = ['cancelled', 'rejected', 'converted_to_order', 'quotation_confirmed']
const aiUiEnabled = import.meta.env.VITE_HANDMADE_AI_ENABLED === 'true'

export default function HandmadeWorkflow({ request, adminView = false, customerDetailView = false, onChanged, onReady }) {
  const navigate = useNavigate()
  const [workflow, setWorkflow] = useState(null)
  const [samples, setSamples] = useState([])
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [action, setAction] = useState('')
  const [revision, setRevision] = useState('')
  const [image, setImage] = useState(null)
  const [form, setForm] = useState({ unit_price: '', quantity: String(request.quantity || 1), shipping_fee: '0', completion_days: '7', note: '', design_note: '', sample_id: '', ai_option_id: '' })
  const [delivery, setDelivery] = useState({ receiver_name: '', receiver_phone: '', shipping_address: '', accept_terms: false })
  const [viewProposalId, setViewProposalId] = useState('')

  const load = useCallback(async () => {
    onReady?.(null)
    const response = await api.get(`/custom-requests/${request.id}/workflow`)
    const data = response.data.data
    let designs = []
    if (data.ready) {
      const result = await api.get(`/custom-requests/${request.id}/design-samples`)
      designs = result.data.data || []
    }
    setSamples(designs)
    setWorkflow(data)
    onReady?.(permitsLegacyControls(data) ? false : null)
  }, [request, onReady])

  useEffect(() => {
    let alive = true
    load().catch((e) => { if (alive) setError(e.response?.data?.message || 'Không thể tải mẫu và báo giá.') })
    return () => { alive = false }
  }, [load])

  const refresh = async () => { await load(); await onChanged?.() }
  const run = async (task) => {
    setBusy(true); setError(''); setMessage('')
    try { await task() } catch (e) { setError(e.response?.data?.message || 'Không thể xử lý. Vui lòng thử lại.') }
    finally { setBusy(false) }
  }
  const proposal = workflow?.proposals?.[0]
  const displayedProposal = workflow?.proposals?.find((item) => String(item.id) === String(viewProposalId)) || proposal
  const isCurrentProposalDisplayed = !customerDetailView || !proposal || String(displayedProposal?.id) === String(proposal.id)
  const selected = workflow?.options?.find((option) => option.selected_at)
  const closed = closedStatuses.includes(request.status) || Boolean(request.order)
  const canConfirm = !closed && proposal?.status === 'sent' && proposal?.quotation_status === 'sent' && request.status === 'waiting_quotation'
  const updateForm = (event) => setForm((current) => ({ ...current, [event.target.name]: event.target.value }))
  const editProposal = () => {
    setImage(null)
    setForm({ unit_price: String(proposal.unit_price), quantity: String(proposal.quantity), shipping_fee: String(proposal.shipping_fee), completion_days: String(proposal.completion_days), note: proposal.note || '', design_note: proposal.design_note || '', sample_id: String(proposal.design_sample_id), ai_option_id: '' })
    setAction('edit')
  }
  const sendProposal = (event) => {
    event.preventDefault()
    run(async () => {
      const payload = new FormData()
      Object.entries(form).forEach(([key, value]) => payload.append(key, value))
      if (image) payload.append('image', image)
      await api.post(`/custom-requests/admin/${request.id}/proposals`, payload)
      setImage(null)
      setAction('')
      await refresh()
      setMessage('Đã gửi mẫu và báo giá. Khách có thể xác nhận đặt hàng ngay.')
    })
  }
  const confirmOrder = (event) => {
    event.preventDefault()
    run(async () => {
      const response = await api.post(`/custom-requests/${request.id}/proposals/${proposal.id}/confirm-order`, {
        ...delivery, confirmation_token: proposal.confirmation_token,
      })
      navigate(`/orders/${response.data.data.id}`)
    })
  }
  const requestRevision = (event) => {
    event.preventDefault()
    run(async () => {
      await api.post(`/custom-requests/${request.id}/proposals/${proposal.id}/revision`, { content: revision })
      setAction(''); setRevision(''); await refresh()
      setMessage('Đã gửi chỉnh sửa. Shop sẽ cập nhật phần cần thay đổi.')
    })
  }

  if (!workflow) return <section className="handmade-workflow" aria-live="polite">{error || 'Đang tải mẫu và báo giá…'}</section>
  if (!usesCombinedWorkflow(request, workflow, samples)) {
    // Legacy requests use the existing admin controls below; avoid a redundant workflow notice.
    if (adminView && permitsLegacyControls(workflow)) return null
    return !permitsLegacyControls(workflow) || adminView
      ? <section className="handmade-workflow hw-notice" role="status">{workflow.message || 'Chưa xác minh được quy trình. Vui lòng liên hệ cửa hàng; thao tác thay đổi đang khóa.'}</section>
      : null
  }

  return (
    <section className="handmade-workflow">
      <header className="hw-heading"><div>{adminView && <span className="section-eyebrow">Đặt riêng</span>}<h2>{adminView ? 'Mẫu và báo giá chính thức' : 'Mẫu và báo giá từ cửa hàng'}</h2></div><button className="btn btn-outline-custom" type="button" disabled={busy} onClick={() => run(refresh)}>{adminView ? 'Cập nhật' : 'Làm mới'}</button></header>
      {error && <p className="alert alert-danger" role="alert">{error}</p>}
      {message && <p className="alert alert-success" role="status">{message}</p>}

      {!closed && !proposal && (
        <div className="hw-ai-section">
          <div className="hw-heading"><div><h3>{adminView ? 'Gợi ý khách đã chọn' : 'Gợi ý mẫu theo ý tưởng'}</h3><p>{aiUiEnabled && workflow.ai_enabled ? 'Tạo ảnh bằng dịch vụ AI thật; có thể phát sinh phí. Shop sẽ xác nhận khả năng thực hiện và giá.' : 'Tạo ảnh AI đang tắt; chưa gửi yêu cầu tới dịch vụ và không phát sinh chi phí. Bạn vẫn có thể gửi ảnh tham khảo cho shop.'}</p></div>
            {!adminView && <button type="button" className="btn btn-outline-custom" disabled={busy || !aiUiEnabled || !workflow.ai_enabled || selected} onClick={() => run(async () => {
              await api.post(`/custom-requests/${request.id}/ai-options`); await refresh()
            })}>{busy ? 'Đang xử lý…' : 'Tạo 3 mẫu bằng AI'}</button>}
          </div>
          {workflow.options.length > 0 && <div className="hw-options">{workflow.options.map((option) => <article className={`hw-option ${option.selected_at ? 'is-selected' : ''}`} key={option.id}>
            <a href={getImageSrc(option.image_url)} target="_blank" rel="noreferrer"><img src={getImageSrc(option.image_url)} alt={`Mẫu gợi ý ${option.id}`} /></a>
            {option.selected_at ? <strong>Khách đã chọn</strong> : !adminView && <button type="button" className="btn btn-outline-custom" disabled={busy} onClick={() => run(async () => {
              await api.post(`/custom-requests/${request.id}/ai-options/${option.id}/select`); await refresh()
            })}>Chọn mẫu này</button>}
          </article>)}</div>}
        </div>
      )}

      {proposal ? <>
        {customerDetailView && workflow.proposals.length > 1 && <div className="hw-version-selector">
          <label htmlFor={`hw-proposal-view-${request.id}`}>Xem mẫu và báo giá
            <select id={`hw-proposal-view-${request.id}`} value={displayedProposal?.id || proposal.id} onChange={(event) => setViewProposalId(event.target.value)}>
              {workflow.proposals.map((item, index) => <option key={item.id} value={item.id}>{item.quotation_code || `Mẫu ${workflow.proposals.length - index}`}{index === 0 ? ' · Mới nhất' : ''}</option>)}
            </select>
          </label>
        </div>}
        {customerDetailView ? <div className="hw-proposal hw-proposal--customer-detail">
          <div className="hw-proposal-visual">
            <div className="hw-design-title-row"><h3>{displayedProposal.design_name || 'Mẫu thiết kế'}</h3><span className="hw-status">{displayedProposal.status === 'confirmed' ? 'Đã xác nhận' : displayedProposal.status === 'revision_requested' ? 'Đang chờ chỉnh sửa' : closed ? request.status_label : 'Chờ xác nhận'}</span></div>
            <a className="hw-proposal-image" href={getImageSrc(displayedProposal.image_url)} target="_blank" rel="noreferrer"><img src={getImageSrc(displayedProposal.image_url)} alt={`Mẫu thiết kế trong báo giá ${displayedProposal.quotation_code}`} /></a>
            <div className="hw-design-meta">
              <p><span>Ngày gửi</span><strong>{formatDateTime(displayedProposal.created_at)}</strong></p>
              {(displayedProposal.design_note || displayedProposal.note) && <p><span>Ghi chú</span><strong>{[displayedProposal.design_note, displayedProposal.note].filter(Boolean).join(' ')}</strong></p>}
            </div>
          </div>
          <div className="hw-proposal-info">
            <h3 className="hw-quotation-title">Báo giá {displayedProposal.quotation_code}</h3>
            <dl><div><dt>Đơn giá × số lượng</dt><dd>{currency(displayedProposal.unit_price)} × {displayedProposal.quantity}</dd></div><div><dt>Tổng tiền hàng</dt><dd>{currency(displayedProposal.subtotal ?? Number(displayedProposal.unit_price) * Number(displayedProposal.quantity))}</dd></div><div><dt>Phí vận chuyển</dt><dd>{currency(displayedProposal.shipping_fee)}</dd></div><div className="hw-total"><dt>Tổng thanh toán</dt><dd>{currency(displayedProposal.total_amount)}</dd></div><div><dt>Tiền đặt cọc</dt><dd>{currency(Math.round(Number(displayedProposal.unit_price) * Number(displayedProposal.quantity) * 0.5))}</dd></div><div><dt>Thời gian dự kiến</dt><dd>{displayedProposal.completion_days} ngày sau khi nhận cọc</dd></div><div><dt>Trạng thái báo giá</dt><dd>{displayedProposal.quotation_status_label || displayedProposal.status_label || (displayedProposal.quotation_status === 'confirmed' ? 'Đã xác nhận' : 'Chờ xác nhận')}</dd></div></dl>
            {displayedProposal.revision_note && <p className="hw-notice"><strong>Nội dung cần sửa:</strong> {displayedProposal.revision_note}</p>}
            {isCurrentProposalDisplayed && !adminView && canConfirm && <div className="hw-actions" id="request-confirm-actions"><button className="btn btn-primary-custom" type="button" disabled={busy} onClick={() => setAction('confirm')}>Xác nhận mẫu và đặt hàng</button><button className="btn btn-outline-custom" type="button" disabled={busy} onClick={() => setAction('revision')}>Yêu cầu chỉnh sửa</button></div>}
            {displayedProposal.order_id && <Link className="btn btn-primary-custom" to={`${adminView ? '/admin' : ''}/orders/${displayedProposal.order_id}`}>Xem đơn hàng</Link>}
          </div>
        </div> : <div className="hw-proposal">
          <a className="hw-proposal-image" href={getImageSrc(proposal.image_url)} target="_blank" rel="noreferrer"><img src={getImageSrc(proposal.image_url)} alt="Mẫu shop đề xuất trong báo giá" /></a>
          <div className="hw-proposal-info">
            <span className="hw-status">{proposal.status === 'confirmed' ? 'Đã xác nhận' : proposal.status === 'revision_requested' ? 'Đang chờ chỉnh sửa' : closed ? request.status_label : 'Chờ xác nhận'}</span>
            <h3>{proposal.quotation_code}</h3>
            <dl><div><dt>Đơn giá × số lượng</dt><dd>{currency(proposal.unit_price)} × {proposal.quantity}</dd></div><div><dt>Phí giao hàng</dt><dd>{currency(proposal.shipping_fee)}</dd></div><div className="hw-total"><dt>Tổng cộng</dt><dd>{currency(proposal.total_amount)}</dd></div><div><dt>Cọc 50% tiền hàng</dt><dd>{currency(Math.round(Number(proposal.unit_price) * Number(proposal.quantity) * 0.5))}</dd></div><div><dt>Dự kiến hoàn thiện</dt><dd>{proposal.completion_days} ngày sau khi nhận cọc</dd></div></dl>
            {proposal.design_note && <p>{proposal.design_note}</p>}{proposal.note && <p>{proposal.note}</p>}
            {proposal.revision_note && <p className="hw-notice"><strong>Nội dung cần sửa:</strong> {proposal.revision_note}</p>}
            {!adminView && canConfirm && <div className="hw-actions" id="request-confirm-actions"><button className="btn btn-primary-custom" type="button" disabled={busy} onClick={() => setAction('confirm')}>Xác nhận mẫu và đặt hàng</button><button className="btn btn-outline-custom" type="button" disabled={busy} onClick={() => setAction('revision')}>Yêu cầu chỉnh sửa</button></div>}
            {proposal.order_id && <Link className="btn btn-primary-custom" to={`${adminView ? '/admin' : ''}/orders/${proposal.order_id}`}>Xem đơn hàng</Link>}
          </div>
        </div>}
        {workflow.proposals.length > 1 && !customerDetailView && <details className="hw-history"><summary>Đề xuất trước ({workflow.proposals.length - 1})</summary>{workflow.proposals.slice(1).map((item) => <p key={item.id}><a href={getImageSrc(item.image_url)} target="_blank" rel="noreferrer">{item.quotation_code}</a><span>{currency(item.total_amount)}</span><span>{item.completion_days} ngày</span></p>)}</details>}
      </> : <p className="hw-notice">{adminView ? 'Gửi ảnh mẫu kèm giá và thời gian hoàn thiện trong một lần.' : 'Shop đang xem yêu cầu và sẽ gửi mẫu kèm báo giá tại đây.'}</p>}

      {!adminView && isCurrentProposalDisplayed && canConfirm && action === 'confirm' && <form className="hw-form" onSubmit={confirmOrder}>
        <h3>Thông tin nhận hàng</h3><div className="hw-fields"><label>Người nhận<input required maxLength={150} value={delivery.receiver_name} onChange={(e) => setDelivery({ ...delivery, receiver_name: e.target.value })} autoComplete="name" /></label><label>Số điện thoại<input required type="tel" pattern="[+0-9 .\-]{8,20}" value={delivery.receiver_phone} onChange={(e) => setDelivery({ ...delivery, receiver_phone: e.target.value })} autoComplete="tel" /></label><label className="hw-full">Địa chỉ nhận hàng<textarea required maxLength={1500} rows={2} value={delivery.shipping_address} onChange={(e) => setDelivery({ ...delivery, shipping_address: e.target.value })} autoComplete="street-address" /></label></div>
        <label className="hw-consent"><input type="checkbox" required checked={delivery.accept_terms} onChange={(e) => setDelivery({ ...delivery, accept_terms: e.target.checked })} /><span>Tôi đồng ý với mẫu, tổng giá {currency(proposal.total_amount)}, thời gian dự kiến và cọc 50% tiền hàng. Phí giao hàng được thu cùng phần còn lại.</span></label>
        <div className="hw-actions"><button className="btn btn-outline-custom" type="button" disabled={busy} onClick={() => setAction('')}>Quay lại</button><button className="btn btn-primary-custom" type="submit" disabled={busy}>{busy ? 'Đang tạo đơn…' : 'Đồng ý và đặt hàng'}</button></div>
      </form>}
      {!adminView && isCurrentProposalDisplayed && canConfirm && action === 'revision' && <form className="hw-form" onSubmit={requestRevision}><label>Nội dung cần chỉnh sửa<textarea required maxLength={2000} rows={3} value={revision} onChange={(e) => setRevision(e.target.value)} /></label><div className="hw-actions"><button type="button" className="btn btn-outline-custom" onClick={() => setAction('')} disabled={busy}>Quay lại</button><button type="submit" className="btn btn-primary-custom" disabled={busy}>Gửi chỉnh sửa</button></div></form>}

      {adminView && !closed && <>
        {proposal && action !== 'edit' ? <button type="button" className="btn btn-outline-custom" disabled={busy} onClick={editProposal}>Cập nhật mẫu và báo giá</button> : <form className="hw-form" onSubmit={sendProposal}>
          <h3>{proposal ? 'Cập nhật đề xuất' : 'Gửi mẫu và báo giá'}</h3>
          <div className="hw-fields">
            <label className="hw-full">Ảnh mẫu<input key={proposal?.id || 'new'} type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => {
              const file = e.target.files?.[0]
              if (file && (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024)) { setError('Ảnh JPG, PNG hoặc WEBP, tối đa 5MB.'); e.target.value = ''; return }
              setImage(file || null)
            }} /></label>
            {!image && <label className="hw-full">Hoặc dùng mẫu đã có<select value={form.ai_option_id ? `ai:${form.ai_option_id}` : form.sample_id ? `sample:${form.sample_id}` : ''} onChange={(e) => {
              const [kind, id] = e.target.value.split(':'); setForm({ ...form, sample_id: kind === 'sample' ? id : '', ai_option_id: kind === 'ai' ? id : '' })
            }}><option value="">Chọn mẫu</option>{selected && <option value={`ai:${selected.id}`}>Xác nhận mẫu AI khách đã chọn</option>}{samples.map((sample) => <option key={sample.id} value={`sample:${sample.id}`}>Mẫu #{sample.version}</option>)}</select></label>}
            <label>Đơn giá<input name="unit_price" type="number" min="1" max="9999999999" step="1" required value={form.unit_price} onChange={updateForm} /></label><label>Số lượng<input name="quantity" type="number" min="1" max="10000" required value={form.quantity} onChange={updateForm} /></label><label>Phí giao hàng<input name="shipping_fee" type="number" min="0" required value={form.shipping_fee} onChange={updateForm} /></label><label>Hoàn thiện dự kiến (ngày)<input name="completion_days" type="number" min="1" max="365" required value={form.completion_days} onChange={updateForm} /></label><label className="hw-full">Ghi chú mẫu<textarea name="design_note" maxLength={2000} rows={2} value={form.design_note} onChange={updateForm} /></label><label className="hw-full">Điều kiện / ghi chú báo giá<textarea name="note" maxLength={2000} rows={2} value={form.note} onChange={updateForm} /></label>
          </div><div className="hw-heading"><strong>Tổng: {currency(Number(form.unit_price || 0) * Number(form.quantity || 0) + Number(form.shipping_fee || 0))}</strong><button className="btn btn-primary-custom" type="submit" disabled={busy || (!image && !form.sample_id && !form.ai_option_id)}>{busy ? 'Đang gửi…' : 'Gửi mẫu và báo giá'}</button></div>
        </form>}
      </>}
    </section>
  )
}
