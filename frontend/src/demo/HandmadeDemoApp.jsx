import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { demoApi as api, TOKEN_KEY, errorText } from './demoApi'
import { HandmadeV2Progress, HandmadeV2Samples, HandmadeV2Quotation } from '../components/HandmadeV2ReadViews'
const Demo = createContext(null)
const phases = { awaiting_samples: 'Chờ ba mẫu DEMO', choosing_sample: 'Khách chọn mẫu', shop_review: 'Chờ shop xác nhận mẫu', shop_approved: 'Shop đã xác nhận mẫu', quote_sent: 'Chờ khách xác nhận báo giá', quote_accepted: 'Đã đồng ý báo giá — chưa tạo đơn', rejected: 'Khách đã từ chối báo giá', cancelled: 'Đã hủy' }
const pathFor = user => user.role === 'admin' ? '/admin/requests' : '/requests'
function Login() {
  const { user, login } = useContext(Demo), [accounts, setAccounts] = useState([]), [selected, setSelected] = useState('khach-a'), [password, setPassword] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { api.get('/demo/accounts').then(r => setAccounts(r.data.data)).catch(e => setError(errorText(e))) }, [])
  if (user) return <Navigate to={pathFor(user)} replace />
  return <div className="demo-login demo-panel"><span className="demo-eyebrow">GÓC HANDMADE • DEMO</span><h1>Mỗi ý tưởng,<br />một chút yêu thương.</h1><p>Trải nghiệm yêu cầu riêng với ba mẫu minh họa. Không gọi AI, không thu tiền thật.</p>
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); setError(''); try { await login(selected, password) } catch (err) { setError(errorText(err)) } finally { setBusy(false) } }}>
      <label>Tài khoản DEMO<select aria-label="Tài khoản DEMO" value={selected} onChange={e => setSelected(e.target.value)}>{accounts.map(a => <option key={a.login} value={a.login}>{a.name} · {a.role === 'admin' ? 'Cửa hàng' : 'Khách hàng'}</option>)}</select></label>
      <label>Mật khẩu DEMO<input aria-label="Mật khẩu DEMO" type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="off" /></label>
      <p className="demo-muted">Mật khẩu giả lập công khai: <code>LENNHA-DEMO-ONLY</code>. Không nhập mật khẩu thật.</p>
      {error && <p role="alert" className="demo-error">{error}</p>}<button disabled={busy || !accounts.length}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập DEMO'}</button>
    </form></div>
}
function Requests() {
  const { user, tick } = useContext(Demo), [rows, setRows] = useState([]), [error, setError] = useState(''), [loading, setLoading] = useState(true)
  useEffect(() => { setLoading(true); api.get('/demo/requests').then(r => { setRows(r.data.data); setError('') }).catch(e => setError(errorText(e))).finally(() => setLoading(false)) }, [tick, user.id])
  return <><div className="demo-title"><div><span className="demo-eyebrow">{user.role === 'admin' ? 'BÀN LÀM VIỆC CỦA SHOP' : 'Ý TƯỞNG CỦA BẠN'}</span><h1>{user.role === 'admin' ? 'Yêu cầu Handmade DEMO' : 'Góc Handmade của mình'}</h1><p>Chỉ hiển thị yêu cầu thuộc tài khoản DEMO của phiên thử nghiệm.</p></div>{user.role === 'customer' && <Link className="demo-button" to="/requests/new">Gửi yêu cầu mới</Link>}</div>
    {error && <p className="demo-error" role="alert">{error}</p>}{loading ? <p>Đang tải…</p> : !rows.length ? <div className="demo-panel"><h2>Chưa có yêu cầu nào</h2><p>Hãy bắt đầu với một mô tả sản phẩm bạn yêu thích.</p></div> : <div className="demo-request-list">{rows.map(r => <Link key={r.id} className="demo-panel demo-request" to={pathFor(user) + '/' + r.id}><div><small>#{r.id} · {r.customerName}</small><h2>{r.title}</h2><span>{phases[r.phase] || 'Cần kiểm tra workflow'}</span></div><span aria-hidden="true">Xem chi tiết →</span></Link>)}</div>}
  </>
}
function NewRequest() {
  const { user, mutate, busy, pending } = useContext(Demo), [title, setTitle] = useState(''), [description, setDescription] = useState('')
  if (user.role !== 'customer') return <Navigate to="/admin/requests" replace />
  return <section className="demo-panel demo-form-page"><Link to="/requests">← Yêu cầu của tôi</Link><h1>Kể shop nghe ý tưởng của bạn</h1><p>Chỉ dùng mô tả giả lập. Ba ảnh tiếp theo là mẫu DEMO cố định, chưa được AI tạo theo mô tả.</p>
    <form onSubmit={e => { e.preventDefault(); mutate('/custom-requests/v2', { title, description }) }}>
      <label>Tên sản phẩm<input name="title" value={title} onChange={e => setTitle(e.target.value)} minLength={3} maxLength={180} required placeholder="Ví dụ: Túi len màu tím nhạt" /></label>
      <label>Mô tả ý tưởng<textarea name="description" value={description} onChange={e => setDescription(e.target.value)} minLength={10} maxLength={5000} rows={6} required placeholder="Màu sắc, dáng túi, họa tiết và kích thước mong muốn…" /></label>
      <button disabled={busy || !!pending}>Gửi yêu cầu Handmade V2</button>
    </form></section>
}
function QuoteForm({ detail }) {
  const { mutate, busy, pending } = useContext(Demo)
  const [form, setForm] = useState({ baseUnitPrice: '', additionalUnitCost: '', additionalCostNote: '', quantity: '', shippingFee: '', completionDays: '', note: '', expiresAt: '' })
  const change = e => setForm(v => ({ ...v, [e.target.name]: e.target.value }))
  const inputs = [['baseUnitPrice', 'Giá gốc mỗi sản phẩm'], ['additionalUnitCost', 'Phụ phí mỗi sản phẩm (nhập 0 nếu không có)'], ['quantity', 'Số lượng'], ['shippingFee', 'Phí vận chuyển (nhập 0 nếu miễn phí)'], ['completionDays', 'Số ngày thực hiện']]
  return <section className="demo-panel"><h2>Gửi báo giá chính thức</h2><p className="demo-muted">Giá và phí phải do admin nhập. Backend tính tổng; không tự đoán chi phí.</p>
    <form onSubmit={e => { e.preventDefault(); mutate('/custom-requests/v2/admin/' + detail.requestId + '/quotations', {
      ...form, quantity: Number(form.quantity), completionDays: Number(form.completionDays), expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
      expectedRevision: detail.revision, batchId: detail.batch.id, optionId: detail.selectedOptionId, selectionId: detail.selectionId, approvalId: detail.confirmedSample.decisionId,
    }) }}>
      <div className="demo-fields">{inputs.map(([name, label]) => <label key={name}>{label}<input name={name} type="number" step={['quantity','completionDays'].includes(name) ? '1' : '0.01'} min={['baseUnitPrice','quantity','completionDays'].includes(name) ? (name === 'baseUnitPrice' ? '0.01' : '1') : '0'} max={name === 'quantity' ? '10000' : name === 'completionDays' ? '365' : '9999999999.99'} value={form[name]} onChange={change} required /></label>)}</div>
      <label>Giải thích phụ phí<input name="additionalCostNote" value={form.additionalCostNote} onChange={change} maxLength={1000} required={Number(form.additionalUnitCost) > 0} /></label>
      <label>Ghi chú báo giá<textarea name="note" value={form.note} onChange={change} maxLength={2000} /></label>
      <label>Hạn hiệu lực (tùy chọn, giờ máy của bạn)<input name="expiresAt" type="datetime-local" value={form.expiresAt} onChange={change} /></label>
      <p className="demo-muted">Để trống hạn hiệu lực nghĩa là không đặt hạn. Thời điểm gửi lên được chuyển sang UTC.</p>
      <button disabled={busy || !!pending}>Gửi báo giá chính thức</button>
    </form></section>
}
function Quotation({ detail }) {
  const { user, mutate, busy, pending } = useContext(Demo), [reason, setReason] = useState(''), q = detail.quotation
  if (!q) return null
  const decision = action => mutate('/custom-requests/v2/' + detail.requestId + '/quotations/' + q.id + '/' + action, { expectedRevision: detail.revision, quoteVersion: q.version, ...(action === 'reject' ? { reason } : {}) })
  return <HandmadeV2Quotation quotation={q} demo>
    {user.role === 'customer' && detail.phase === 'quote_sent' && <div className="demo-decision">
      <button disabled={!q.canAccept || busy || !!pending} onClick={() => decision('accept')}>Đồng ý báo giá (chưa tạo đơn)</button>
      <form onSubmit={e => { e.preventDefault(); decision('reject') }}><label>Lý do từ chối báo giá<textarea value={reason} onChange={e => setReason(e.target.value)} maxLength={2000} required /></label><button className="secondary" disabled={busy || !!pending}>Từ chối báo giá</button></form>
    </div>}</HandmadeV2Quotation>
}
function Detail() {
  const { id } = useParams(), { user, tick, mutate, busy, pending, refresh } = useContext(Demo)
  const [detail, setDetail] = useState(null), [error, setError] = useState(''), [reason, setReason] = useState('')
  useEffect(() => { let alive = true; setDetail(null); setError(''); api.get('/demo/requests/' + id).then(r => { if (alive) setDetail(r.data.data) }).catch(e => { if (alive) setError(errorText(e)) }); return () => { alive = false } }, [id, tick])
  if (error) return <section className="demo-panel"><h1>Chưa thể mở yêu cầu</h1><p role="alert" className="demo-error">{error}</p><button onClick={refresh}>Đọc lại trạng thái</button></section>
  if (!detail) return <p>Đang đọc trạng thái từ backend…</p>
  const review = detail.requiresReview || detail.classification !== 'v2' || detail.progress?.requiresReview
  const selected = detail.options?.find(o => o.id === detail.selectedOptionId)
  return <><Link to={pathFor(user)}>← Danh sách yêu cầu</Link><div className="demo-title"><div><span className="demo-eyebrow">YÊU CẦU #{id} · DEMO</span><h1>{detail.request.title}</h1><p>{detail.request.description}</p><span className="demo-chip">{phases[detail.phase] || (review ? 'Cần kiểm tra dữ liệu' : detail.phase)}</span></div><button className="secondary" onClick={refresh} disabled={busy}>Đọc lại trạng thái</button></div>
    {review ? <section className="demo-panel"><h2>Chưa đủ bằng chứng workflow V2</h2><p className="demo-warning">Yêu cầu thuộc luồng cũ hoặc cần kiểm tra. Mọi thao tác ghi V2 đang khóa; không tự chuyển dữ liệu.</p></section> : <>
      <HandmadeV2Progress progress={detail.progress} demo />
      {user.role === 'admin' && detail.phase === 'awaiting_samples' && <section className="demo-panel"><h2>Chuẩn bị ba phương án DEMO</h2><p>Ba ảnh minh họa cố định, không phải ảnh do AI tạo từ yêu cầu.</p><button disabled={busy || !!pending} onClick={() => mutate('/custom-requests/v2/admin/' + id + '/demo-batches', { expectedRevision: detail.revision })}>Đăng ký 3 mẫu DEMO</button></section>}
      <HandmadeV2Samples detail={detail} demo renderAction={option => user.role === 'customer' && ['choosing_sample','shop_review','sample_rejected','shop_revision_requested'].includes(detail.phase) && <button disabled={busy || !!pending || option.id === detail.selectedOptionId} onClick={() => mutate('/custom-requests/v2/' + id + '/options/' + option.id + '/select', { expectedRevision: detail.revision, batchId: detail.batch.id })}>{option.id === detail.selectedOptionId ? 'Đã chọn' : 'Chọn mẫu này'}</button>} />
      {user.role === 'customer' && ['choosing_sample','shop_review','sample_rejected','shop_revision_requested'].includes(detail.phase) && <section className="demo-panel"><h2>Muốn điều chỉnh mẫu?</h2><form onSubmit={e => { e.preventDefault(); mutate('/custom-requests/v2/' + id + '/adjustments', { expectedRevision: detail.revision, reason }) }}><label>Góp ý chỉnh sửa<textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} maxLength={2000} required /></label><button className="secondary" disabled={busy || !!pending}>Gửi góp ý chỉnh sửa</button></form></section>}
      {!!detail.adjustments?.length && <section className="demo-panel"><h2>Lịch sử góp ý</h2>{detail.adjustments.map(a => <p key={a.id}>{a.reason}</p>)}</section>}
      {user.role === 'admin' && detail.phase === 'shop_review' && selected && <section className="demo-panel"><h2>Kiểm tra mẫu khách đã chọn</h2><p>{selected.title}. Xác nhận mẫu chỉ là xác nhận có thể sản xuất, chưa phải báo giá.</p><button disabled={busy || !!pending} onClick={() => mutate('/custom-requests/v2/admin/' + id + '/options/' + selected.id + '/approve', { expectedRevision: detail.revision, batchId: detail.batch.id, selectionId: detail.selectionId })}>Shop xác nhận mẫu khách chọn</button></section>}
      {detail.confirmedSample && <section className="demo-panel demo-confirmed"><h2>✓ Shop đã xác nhận mẫu</h2><p>Mẫu #{detail.confirmedSample.id} · {new Date(detail.confirmedSample.confirmedAt).toLocaleString('vi-VN')}.</p><p>Xác nhận này không phải bằng chứng đã nhận tiền.</p></section>}
      {user.role === 'admin' && detail.phase === 'shop_approved' && <QuoteForm detail={detail} />}
      <Quotation detail={detail} />
      {detail.phase === 'quote_accepted' && <section className="demo-panel"><h2>Đã chốt báo giá</h2><p>Bản DEMO dừng trước bước tạo đơn và thanh toán. Các bước 5–8 chưa hoàn thành.</p></section>}
    </>}</>
}
export default function HandmadeDemoApp() {
  const [user, setUser] = useState(null), [booting, setBooting] = useState(true), [gate, setGate] = useState(false), [bootError, setBootError] = useState(''), [tick, setTick] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState(''), [pending, setPending] = useState(null)
  const opRef = useRef(null), lock = useRef(false)
  const navigate = useNavigate(), keyFor = id => 'lnm.handmade.demo.pending.' + id
  useEffect(() => { (async () => { try { const r = await api.get('/demo/status'); if (r.data.data?.demo !== true || r.data.data.database !== 'handmade_shop_test' || r.data.data.port !== 13306) throw Error('DEMO identity not proven'); setGate(true); if (sessionStorage.getItem(TOKEN_KEY)) { try { const me = await api.get('/demo/me'); setUser(me.data.data) } catch { sessionStorage.removeItem(TOKEN_KEY) } } } catch { setBootError('Không xác minh được môi trường DEMO. Không kết nối website thật hoặc mở thao tác ghi.') } finally { setBooting(false) } })() }, [])
  useEffect(() => { try { const p = user && JSON.parse(sessionStorage.getItem(keyFor(user.id)) || 'null'); opRef.current = p && p.actorId === user.id && p.path?.startsWith('/custom-requests/v2') ? p : null; setPending(opRef.current) } catch { opRef.current = null; setPending(null) } }, [user?.id])
  const refresh = () => setTick(v => v + 1)
  const login = async (login, password) => { const r = await api.post('/demo/login', { login, password }); sessionStorage.setItem(TOKEN_KEY, r.data.token); setUser(r.data.user); setError(''); setMessage(''); navigate(pathFor(r.data.user)) }
  const logout = () => { if (lock.current) return; sessionStorage.removeItem(TOKEN_KEY); setUser(null); setError(''); setMessage(''); navigate('/login') }
  const send = async op => {
    if (lock.current || !user || op.actorId !== user.id) return
    lock.current = true
    setBusy(true); setError(''); setMessage('')
    try {
      const r = await api.post(op.path, op.payload, { headers: { 'Idempotency-Key': op.key } })
      if (!r.data.success) throw Error('Unconfirmed response')
      sessionStorage.removeItem(keyFor(user.id)); opRef.current = null; setPending(null); refresh(); setMessage(r.data.data.replayed ? 'Đã đọc lại kết quả lần gửi trước; không tạo thao tác trùng.' : 'Thao tác đã được backend xác nhận.')
      if (r.data.data.requestId) navigate(pathFor(user) + '/' + r.data.data.requestId)
      return r.data.data
    } catch (e) {
      setError(errorText(e))
      if ([400,404,409].includes(e.response?.status)) { sessionStorage.removeItem(keyFor(user.id)); opRef.current = null; setPending(null); refresh() }
      if (e.response?.status === 401) { sessionStorage.removeItem(TOKEN_KEY); setUser(null); navigate('/login') }
    } finally { lock.current = false; setBusy(false) }
  }
  const mutate = (path, payload) => {
    if (lock.current || opRef.current) { setError('Còn thao tác chưa rõ kết quả. Hãy thử lại đúng yêu cầu cũ trước.'); return }
    const op = { path, payload, actorId: user.id, key: crypto.randomUUID() }; sessionStorage.setItem(keyFor(user.id), JSON.stringify(op)); opRef.current = op; setPending(op); return send(op)
  }
  if (booting) return <main className="demo-shell"><p>Đang xác minh môi trường DEMO…</p></main>
  if (!gate) return <main className="demo-shell"><h1>DEMO chưa sẵn sàng</h1><p role="alert">{bootError}</p></main>
  const protect = node => user ? node : <Navigate to="/login" replace />
  return <Demo.Provider value={{ user, tick, busy, pending, mutate, refresh, login }}><div className="demo-ribbon">DEMO độc lập · handmade_shop_test:13306 · Không thu tiền thật</div><header className="demo-header"><Link to={user ? pathFor(user) : '/login'} className="demo-brand"><span aria-hidden="true">🧶</span><div><strong>Len Nhà Mình</strong><small>Handmade từ những điều nhỏ xinh</small></div></Link>{user && <nav><Link to={pathFor(user)}>Yêu cầu Handmade</Link><span>{user.name}</span><button className="secondary" onClick={logout} disabled={busy}>Đổi tài khoản / Đăng xuất</button></nav>}</header>
    <main className="demo-shell">{error && <p role="alert" className="demo-error">{error}</p>}{message && <p role="status" className="demo-success">{message}</p>}{pending && <div className="demo-warning">Đang giữ mã của lần gửi trước. Nếu chưa rõ kết quả, chỉ thử lại cùng yêu cầu. <button disabled={busy} onClick={() => send(pending)}>Thử lại cùng yêu cầu</button></div>}
      <Routes><Route path="/login" element={<Login />} /><Route path="/requests/new" element={protect(<NewRequest />)} /><Route path="/requests" element={protect(<Requests />)} /><Route path="/requests/:id" element={protect(<Detail />)} /><Route path="/admin/requests" element={protect(user?.role === 'admin' ? <Requests /> : <Navigate to="/requests" replace />)} /><Route path="/admin/requests/:id" element={protect(user?.role === 'admin' ? <Detail /> : <Navigate to="/requests" replace />)} /><Route path="*" element={<Navigate to={user ? pathFor(user) : '/login'} replace />} /></Routes>
    </main><footer className="demo-footer">Len Nhà Mình · Bản diễn tập Handmade V2 · Ảnh DEMO, không phải AI thật</footer></Demo.Provider>
}
