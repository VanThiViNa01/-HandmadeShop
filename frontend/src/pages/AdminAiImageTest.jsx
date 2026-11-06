import { useEffect, useRef, useState } from 'react'
import api from '../services/api'
import { resizeAiTestReference } from '../utils/resizeAiTestReference'
import { ADMIN_AI_TEST_API, getAdminAiTestErrorMessage } from '../utils/adminAiTestErrors'
import './AdminAiImageTest.css'

const prettyVnd = (value) => `${new Intl.NumberFormat('vi-VN').format(Number(value) || 0)}đ`

async function hydratePreviewImages(preview, signal, activeImageUrls) {
  const options = []
  try {
    for (const option of preview.options || []) {
      const imageResponse = await api.get(option.image_url, { responseType: 'blob', signal })
      const previewUrl = URL.createObjectURL(imageResponse.data)
      activeImageUrls?.add(previewUrl)
      options.push({ ...option, previewUrl })
    }
    return { ...preview, options }
  } catch (error) {
    options.forEach((option) => URL.revokeObjectURL(option.previewUrl))
    throw error
  }
}

function AdminAiImageTest() {
  const [description, setDescription] = useState('')
  const [reference, setReference] = useState(null)
  const [referencePreview, setReferencePreview] = useState('')
  const referencePreviewRef = useRef('')
  const [capability, setCapability] = useState(null)
  const [result, setResult] = useState(null)
  const [savedResults, setSavedResults] = useState([])
  const [selectedIndex, setSelectedIndex] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const requestLock = useRef(false)
  const activeImageUrls = useRef(new Set())

  useEffect(() => {
    const controller = new AbortController()
    let loadingImages = false
    api.get(`${ADMIN_AI_TEST_API}/capability`, { signal: controller.signal })
      .then(async (response) => {
        const data = response.data?.data || null
        if (!data) return
        setCapability(data)
        if (data.latestResult?.options?.length) {
          try {
            loadingImages = true
            const restored = await hydratePreviewImages(data.latestResult, controller.signal, activeImageUrls.current)
            if (!controller.signal.aborted) {
              setResult(restored)
              setSelectedIndex(restored.options[0]?.index ?? null)
              setMessage('Đã khôi phục ảnh từ lượt thử gần nhất; chưa tạo lượt mới.')
            }
          } catch (loadError) {
            if (loadError.name !== 'CanceledError' && loadError.name !== 'AbortError') {
              setError(getAdminAiTestErrorMessage(loadError, 'loading-images'))
            }
        }
        }
        try {
          const savedResponse = await api.get(`${ADMIN_AI_TEST_API}/saved`, { signal: controller.signal })
          const saved = savedResponse.data?.data || []
          const hydrated = await Promise.all(saved.map((item) => hydratePreviewImages(item, controller.signal, activeImageUrls.current)))
          if (!controller.signal.aborted) setSavedResults(hydrated)
        } catch (loadError) {
          if (loadError.name !== 'CanceledError' && loadError.name !== 'AbortError') {
            setError((current) => current || getAdminAiTestErrorMessage(loadError, 'loading-images'))
          }
        }
      })
      .catch((loadError) => {
        if (loadError.name !== 'CanceledError' && loadError.name !== 'AbortError') {
          setError(getAdminAiTestErrorMessage(loadError, loadingImages ? 'loading-images' : 'preparing'))
        }
      })
    return () => controller.abort()
  }, [])

  useEffect(() => () => {
    if (referencePreviewRef.current) URL.revokeObjectURL(referencePreviewRef.current)
  }, [])

  useEffect(() => () => {
    activeImageUrls.current.forEach((previewUrl) => URL.revokeObjectURL(previewUrl))
    activeImageUrls.current.clear()
  }, [])

  const releasePreview = (preview) => {
    preview?.options?.forEach((option) => {
      if (option.previewUrl && activeImageUrls.current.delete(option.previewUrl)) URL.revokeObjectURL(option.previewUrl)
    })
  }

  const handleGenerate = async (event) => {
    event.preventDefault()
    if (requestLock.current || busy) return
    setError('')
    setMessage('')
    if (!description.trim()) { setError('Nhập mô tả thiết kế bằng tiếng Việt.'); return }
    if (!reference) { setError('Chọn ảnh tham khảo trước khi tạo mẫu.'); return }
    if (!capability?.enabled) { setError('Chế độ thử nghiệm đang tắt trên máy chủ.'); return }

    requestLock.current = true
    setBusy(true)
    let requestStage = 'preparing'
    try {
      const resized = await resizeAiTestReference(reference)
      const form = new FormData()
      form.append('description', description.trim())
      form.append('reference', resized)
      const idempotencyKey = crypto.randomUUID()
      requestStage = 'submitting'
      const response = await api.post(ADMIN_AI_TEST_API, form, { headers: { 'Idempotency-Key': idempotencyKey } })
      const data = response.data?.data
      if (!data?.testId && !Array.isArray(data?.options)) throw new Error('Máy chủ chưa trả về ảnh thử nghiệm hợp lệ.')
      requestStage = 'loading-images'
      const options = await Promise.all(data.options.map(async (option) => {
        const imageResponse = await api.get(option.image_url, { responseType: 'blob' })
        const previewUrl = URL.createObjectURL(imageResponse.data)
        activeImageUrls.current.add(previewUrl)
        return { ...option, previewUrl }
      }))
      releasePreview(result)
      setResult({ ...data, options })
      setSelectedIndex(options.length ? options[0].index : null)
      setMessage(response.data?.message || 'Đã nhận kết quả thử nghiệm.')
      setCapability((current) => current ? { ...current, usage: data.usage || current.usage } : current)
    } catch (generationError) {
      setError(getAdminAiTestErrorMessage(generationError, requestStage) || generationError.message || 'Không tạo được ảnh thử nghiệm.')
    } finally {
      requestLock.current = false
      setBusy(false)
    }
  }

  const handleSavePreview = async () => {
    if (!result?.id || saving) return
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const response = await api.post(`${ADMIN_AI_TEST_API}/saved`, { previewId: result.id })
      const saved = await hydratePreviewImages(response.data?.data, undefined, activeImageUrls.current)
      setSavedResults((current) => [saved, ...current.filter((item) => item.id !== saved.id)].slice(0, 12))
      setMessage('Đã lưu ảnh thử nghiệm vào kho riêng. Ảnh có thể xem lại sau khi khởi động lại backend.')
    } catch (saveError) {
      setError(getAdminAiTestErrorMessage(saveError, 'saving'))
    } finally {
      setSaving(false)
    }
  }

  const handleReferenceChange = (event) => {
    const file = event.target.files?.[0] || null
    if (referencePreviewRef.current) URL.revokeObjectURL(referencePreviewRef.current)
    referencePreviewRef.current = file ? URL.createObjectURL(file) : ''
    setReferencePreview(referencePreviewRef.current)
    setReference(file)
    releasePreview(result)
    setResult(null)
    setSelectedIndex(null)
    setError('')
    setMessage('')
  }

  const usage = capability?.usage
  return (
    <div className="admin-ai-test-page">
      <header className="admin-ai-test-heading">
        <div>
          <span className="admin-ai-test-eyebrow">KHU VỰC QUẢN TRỊ · THỬ NGHIỆM</span>
          <h1>Thử mẫu handmade bằng AI</h1>
          <p>Tạo ba phương án từ mô tả và ảnh tham khảo. Kết quả chỉ dùng để thử, không gắn vào yêu cầu khách.</p>
        </div>
        <span className={`admin-ai-test-state ${capability?.enabled ? 'is-on' : 'is-off'}`}>
          {capability ? (capability.enabled ? 'Đã bật trên máy chủ' : 'Đang tắt') : 'Đang kiểm tra'}
        </span>
      </header>

      <section className="admin-ai-test-budget" aria-label="Chi phí thử nghiệm">
        <div><span>Model</span><strong>{capability?.model || '@cf/black-forest-labs/flux-2-klein-4b'}</strong></div>
        <div><span>Ước tính một lượt · tối đa 3 ảnh</span><strong>{prettyVnd(capability?.estimatedVndPerBatch ?? 111)}</strong></div>
        <div><span>Lượt hôm nay</span><strong>{usage ? `${usage.usedToday}/${usage.dailyLimit}` : '—'}</strong></div>
        <div><span>Ngân sách thử còn lại</span><strong>{usage ? prettyVnd(usage.remainingBudgetVnd) : '—'}</strong></div>
      </section>

      {!capability?.enabled && <div className="admin-ai-test-notice" role="status">
        Chế độ này mặc định tắt. Trang có thể xem trước, nhưng API sẽ không gọi Cloudflare cho đến khi cờ backend được bật.
      </div>}
      {error && <div className="admin-ai-test-alert" role="alert">{error}</div>}
      {message && <div className="admin-ai-test-success" role="status">{message}{result?.partial && result.failure ? ` ${result.failure.message}` : ''}</div>}

      <div className="admin-ai-test-grid">
        <form className="admin-ai-test-form" onSubmit={handleGenerate}>
          <div className="admin-ai-test-field">
            <label htmlFor="ai-test-description">Mô tả thiết kế</label>
            <textarea id="ai-test-description" value={description} maxLength={700} rows={6} onChange={(event) => setDescription(event.target.value)} placeholder="Ví dụ: Thỏ len móc thủ công màu trắng kem, tai dài, mặc váy yếm xanh nhạt…" />
            <small>{description.length}/700 ký tự</small>
          </div>
          <div className="admin-ai-test-field">
            <label htmlFor="ai-test-reference">Ảnh tham khảo</label>
            <input id="ai-test-reference" type="file" accept="image/jpeg,image/png,image/webp" onChange={handleReferenceChange} />
            <small>JPG, PNG hoặc WEBP · tối đa 5MB. Máy chủ nhận bản JPEG thu nhỏ; tệp gốc không bị thay đổi.</small>
          </div>
          {reference && <div className="admin-ai-test-reference">
            <img src={referencePreview} alt="Ảnh tham khảo gốc đã chọn" />
            <div><strong>Ảnh tham khảo gốc</strong><span>{reference.name}</span></div>
          </div>}
          <div className="admin-ai-test-actions">
            <button type="submit" disabled={busy || !capability?.enabled}>
              {busy ? 'Đang tạo tuần tự…' : 'Tạo 3 mẫu thử'}
            </button>
            <span>Mỗi lần bấm tối đa 3 inference, không tự thử lại.</span>
          </div>
        </form>

        <section className="admin-ai-test-results" aria-live="polite">
          <div className="admin-ai-test-results-head"><div><span className="admin-ai-test-eyebrow">BẢN XEM TRƯỚC</span><h2>Kết quả thiết kế</h2></div>
            {result && <span>Ước tính lượt này: {prettyVnd(result.estimatedCostVnd)}</span>}
          </div>
          {busy ? <div className="admin-ai-test-empty is-loading"><span className="admin-ai-test-spinner" />Đang tạo lần lượt từng phương án…</div>
            : result?.options?.length ? <div className="admin-ai-test-options">{result.options.map((option) => <button type="button" key={option.index} className={`admin-ai-test-option${selectedIndex === option.index ? ' is-selected' : ''}`} aria-pressed={selectedIndex === option.index} onClick={() => setSelectedIndex(option.index)}>
              <img src={option.previewUrl} alt={`Mẫu AI thử nghiệm ${option.index + 1}`} />
              <span><strong>Mẫu {option.index + 1}</strong><em>{selectedIndex === option.index ? 'Đang chọn' : 'Chọn mẫu này'}</em></span>
            </button>)}</div>
              : <div className="admin-ai-test-empty">Ảnh AI sẽ xuất hiện tại đây sau khi tạo.</div>}
          {result?.options?.length > 0 && <p className="admin-ai-test-selection">Đã chọn mẫu {Number(selectedIndex) + 1}. Lựa chọn chỉ tồn tại trong trang thử nghiệm và không làm thay đổi yêu cầu handmade.</p>}
          {result?.options?.length > 0 && <button className="admin-ai-test-save" type="button" onClick={handleSavePreview} disabled={saving}>
            {saving ? 'Đang lưu ảnh…' : 'Lưu ảnh thử nghiệm'}
          </button>}
        </section>
      </div>

      <section className="admin-ai-test-saved" aria-label="Ảnh thử nghiệm đã lưu">
        <div className="admin-ai-test-results-head"><div><span className="admin-ai-test-eyebrow">KHO RIÊNG CỦA BẠN</span><h2>Ảnh đã lưu</h2></div><span>Lưu bền vững · chỉ admin sở hữu xem được</span></div>
        {savedResults.length ? <div className="admin-ai-test-saved-list">{savedResults.map((saved) => <article className="admin-ai-test-saved-item" key={saved.id}>
          <div className="admin-ai-test-saved-meta"><strong>Đã lưu {new Date(saved.createdAt).toLocaleString('vi-VN')}</strong><span>{saved.options.length} ảnh</span></div>
          <div className="admin-ai-test-options">{saved.options.map((option) => <div className="admin-ai-test-option" key={option.index}>
            <img src={option.previewUrl} alt={`Ảnh AI đã lưu ${option.index + 1}`} />
            <span><strong>Mẫu {option.index + 1}</strong><em>Đã lưu</em></span>
          </div>)}</div>
        </article>)}</div> : <div className="admin-ai-test-empty">Chưa có ảnh thử nghiệm nào được lưu.</div>}
      </section>
    </div>
  )
}

export default AdminAiImageTest
