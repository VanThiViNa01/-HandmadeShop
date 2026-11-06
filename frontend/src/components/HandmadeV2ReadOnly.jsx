import { useEffect, useState } from 'react'
import api from '../services/api'
import HandmadeCombined from './HandmadeCombined'
import { HandmadeV2Progress, HandmadeV2Samples, HandmadeV2Quotation, HandmadeV2Order } from './HandmadeV2ReadViews'
import './HandmadeV2ReadOnly.css'
import HandmadeV2Actions from './HandmadeV2Actions'

// Only the production GET contract is consumed here. Test/demo routers stay isolated.
export function OriginalHandmadeV2ReadOnly({ request, adminView = false }) {
  const testActions = import.meta.env.VITE_HANDMADE_TEST_ACTIONS === 'true'
  const requestId = String(request.id)
  const scope = `${adminView ? 'admin' : 'customer'}:${requestId}`
  const [result, setResult] = useState(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    const path = `/custom-requests/${adminView ? 'admin/' : ''}${encodeURIComponent(requestId)}/workflow-detail`
    api.get(path, { signal: controller.signal, timeout: 15000 }).then(response => {
      if (!alive) return
      const data = response.data?.data
      if (response.data?.success !== true || !data || String(data.request?.id) !== requestId
        || !['legacy', 'v2', 'requiresReview'].includes(data.classification)) {
        throw new Error('INVALID_READ_RESPONSE')
      }
      setResult({ scope, request, attempt, data })
    }).catch(() => {
      if (alive) setResult({ scope, request, attempt, error: 'Chưa thể đọc trạng thái Handmade V2. Vui lòng thử lại.' })
    })
    return () => { alive = false; controller.abort() }
  }, [request, requestId, adminView, scope, attempt])

  const current = result?.scope === scope && result.request === request && result.attempt === attempt ? result : null
  const data = current?.data
  // Existing legacy components retain sole ownership of the legacy workflow UI.
  if (data?.classification === 'legacy' && data.requiresReview === false) return null
  return <section className="handmade-v2-readonly quotation-card" aria-label={testActions ? 'Handmade V2 — thử nghiệm' : 'Handmade V2 — chỉ xem'} aria-live="polite">
    <div className="quotation-card__header"><div>
      <span className="section-eyebrow">{testActions ? 'Handmade V2 · Thử nghiệm' : 'Handmade V2 · Chỉ xem'}</span>
      <h2>Theo dõi yêu cầu Handmade</h2>
    </div><button className="btn btn-outline-custom" type="button" disabled={!current} onClick={() => setAttempt(value => value + 1)}>Đọc lại trạng thái</button></div>
    {!current ? <p>Đang đọc trạng thái Handmade…</p> : current.error ? <p role="alert">{current.error}</p>
      : data.classification !== 'v2' || data.requiresReview !== false || data.progress?.requiresReview !== false || !data.detail
        ? <p role="status">Dữ liệu quy trình cần được kiểm tra. Chưa hiển thị tiến trình V2 đã xác minh.</p>
        : <>
          <HandmadeV2Progress progress={data.progress} />
          {data.detail.batch?.source === 'DEMO' && <p className="alert alert-light">Các mẫu bên dưới là hình minh họa DEMO đã lưu trong yêu cầu, không phải ảnh AI thật.</p>}
          <HandmadeV2Samples detail={data.detail} />
          {!data.detail.options?.length && <p>Chưa có lượt mẫu thiết kế hiện hành.</p>}
          <section className="order-detail-card">
            <h3>Xác nhận mẫu của shop</h3>
            {data.detail.shopDecision ? <>
              <p>{({ approved: 'Shop đã xác nhận mẫu', rejected: 'Shop từ chối mẫu', revision_requested: 'Shop yêu cầu chỉnh sửa mẫu' })[data.detail.shopDecision.decision] || 'Cần kiểm tra xác nhận mẫu'} #{data.detail.shopDecision.sampleId}</p>
              <p>{new Date(data.detail.shopDecision.at).toLocaleString('vi-VN')}</p>
              {data.detail.shopDecision.reason && <p>{data.detail.shopDecision.reason}</p>}
            </> : <p>Chưa có xác nhận của shop cho mẫu hiện hành.</p>}
          </section>
          <section className="order-detail-card">
            <h3>Lịch sử góp ý</h3>
            {data.detail.adjustments?.length ? <ol>{data.detail.adjustments.map(item => <li key={item.id}>
              <p>{item.reason}</p><small>{new Date(item.at).toLocaleString('vi-VN')}</small>
            </li>)}</ol> : <p>Chưa có góp ý chỉnh sửa.</p>}
          </section>
          <HandmadeV2Quotation quotation={data.detail.quotation} />
          <HandmadeV2Order order={data.detail.order} adminView={adminView} />
          {!data.detail.quotation && <p>Chưa có báo giá chính thức hiện hành.</p>}
          {testActions
            ? <HandmadeV2Actions key={scope} requestId={requestId} adminView={adminView} onChanged={() => setAttempt(value => value + 1)} />
            : <p>Hiện chỉ xem dữ liệu; các thao tác thay đổi Handmade V2 đang khóa.</p>}
        </>}
  </section>
}

export default function HandmadeV2ReadOnly(props){const productionFlag=import.meta.env.VITE_HANDMADE_COMBINED_ENABLED==='true';const devTestFlag=import.meta.env.DEV&&import.meta.env.VITE_HANDMADE_TEST_COMBINED==='true';return productionFlag||devTestFlag?<HandmadeCombined request={props.request} adminView={props.adminView} onMode={props.onCombinedMode} fallback={<OriginalHandmadeV2ReadOnly {...props}/>}/>:<OriginalHandmadeV2ReadOnly {...props}/> }
