import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import { submitHandmade } from '../services/handmadeSubmit'
import { mergeIdeaSuggestions, requestHandmadeIdeaAnalysis } from '../services/handmadeIdeaSuggestions'
import { getImageSrc } from '../utils/imageUrl'
import './CustomRequestSimple.css'

const productTypes = [
  'Thú len',
  'Móc khóa len',
  'Hoa len',
  'Túi len',
  'Đồ trang trí len',
  'Phụ kiện len',
]

const initialForm = {
  product_type: 'Túi len',
  title: '',
  description: '',
  color: '',
  size: '',
  quantity: 1,
  expected_budget: '',
  desired_date: '',
}

function CustomRequest() {
  const navigate = useNavigate()
  const [formData, setFormData] = useState(initialForm)
  const [images, setImages] = useState([])
  const [imageError, setImageError] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submitLock = useRef(false)
  const ideaTouchedFields = useRef(new Set())
  const ideaAnalysisLock = useRef(false)
  const aiImageLock = useRef(false)
  const [ideaText, setIdeaText] = useState('')
  const [isAnalyzingIdea, setIsAnalyzingIdea] = useState(false)
  const [ideaAiError, setIdeaAiError] = useState('')
  const [ideaAiMessage, setIdeaAiMessage] = useState('')
  const [aiOptions, setAiOptions] = useState([])
  const [aiPreviewId, setAiPreviewId] = useState('')
  const [selectedAiOption, setSelectedAiOption] = useState(null)
  const [isGeneratingImages, setIsGeneratingImages] = useState(false)
  const [aiImageError, setAiImageError] = useState('')
  const [aiImageMessage, setAiImageMessage] = useState('')
  const [categories, setCategories] = useState([])
  useEffect(() => { const c = new AbortController(); api.get('/categories', { signal: c.signal }).then(r => { if (Array.isArray(r.data?.data)) setCategories(r.data.data) }).catch(() => {}); return () => c.abort() }, [])
  const categoryImage = type => { const words = type === 'Túi len' ? ['túi'] : type === 'Thú len' ? ['thú', 'bông'] : type === 'Hoa len' ? ['hoa'] : [type.toLowerCase()]; const found = categories.find(c => words.some(w => c.name.toLowerCase().includes(w))); const url = found?.image_url; return url ? (url.startsWith('http') || url.startsWith('data:') ? url : (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace(/\/api\/?$/, '') + url) : '/images/about-finished-products.png' }



  const previews = useMemo(
    () => images.map((file) => ({ name: file.name, url: URL.createObjectURL(file) })),
    [images],
  )
  useEffect(() => () => previews.forEach(image => URL.revokeObjectURL(image.url)), [previews])

  const handleChange = (event) => {
    const { name, value } = event.target
    ideaTouchedFields.current.add(name)
    setFormData((current) => ({ ...current, [name]: value }))
    if (['product_type', 'description', 'color', 'size'].includes(name)) {
      clearAiOptions()
    }
  }

  const clearAiOptions = () => {
    setAiOptions([])
    setAiPreviewId('')
    setSelectedAiOption(null)
    setAiImageMessage('')
    setAiImageError('')
  }

  const handleAnalyzeIdea = async (event) => {
    event.preventDefault()
    if (ideaAnalysisLock.current) return
    const idea = ideaText.trim()
    setIdeaAiError('')
    setIdeaAiMessage('')
    if (!idea) { setIdeaAiError('Nhập mô tả ý tưởng trước khi phân tích.'); return }
    if (idea.length > 2000) { setIdeaAiError('Mô tả tối đa 2.000 ký tự.'); return }
    if (!localStorage.getItem('token')) { navigate('/login'); return }

    ideaAnalysisLock.current = true
    setIsAnalyzingIdea(true)
    const baseline = { ...formData }
    try {
      const suggestions = await requestHandmadeIdeaAnalysis(api, idea)
      setFormData((current) => mergeIdeaSuggestions(current, suggestions, ideaTouchedFields.current, baseline))
      clearAiOptions()
      setIdeaAiMessage('Gợi ý đã điền vào biểu mẫu. Vui lòng xem lại và chỉnh sửa trước khi gửi yêu cầu.')
    } catch (analysisError) {
      setIdeaAiError(analysisError.response?.data?.message || analysisError.message || 'Chưa thể phân tích lúc này. Bạn vẫn có thể điền form thủ công.')
    } finally {
      ideaAnalysisLock.current = false
      setIsAnalyzingIdea(false)
    }
  }

  const handleGenerateAiImages = async (event) => {
    event.preventDefault()
    if (aiImageLock.current || isSubmitting) return
    const description = formData.description.trim() || ideaText.trim()
    setAiImageError('')
    setAiImageMessage('')
    clearAiOptions()
    if (!description) { setAiImageError('Nhập mô tả ý tưởng ở biểu mẫu trước khi tạo ảnh.'); return }
    if (description.length > 2000) { setAiImageError('Mô tả tối đa 2.000 ký tự.'); return }
    if (!localStorage.getItem('token')) { navigate('/login'); return }

    aiImageLock.current = true
    setIsGeneratingImages(true)
    try {
      const response = await api.post('/custom-requests/ai-design-previews', {
        description,
        product_type: formData.product_type,
        color: formData.color,
        size: formData.size,
      })
      const result = response.data?.data
      if (!result?.preview_id || !Array.isArray(result.options) || result.options.length < 1 || result.options.length > 3) {
        throw new Error('Dịch vụ chưa trả về mẫu ảnh để xem. Vui lòng thử lại sau.')
      }
      setFormData((current) => ({
        ...current,
        title: current.title.trim() ? current.title : description.slice(0, 80),
        description: current.description.trim() ? current.description : description,
      }))
      setAiPreviewId(result.preview_id)
      setAiOptions(result.options)
      setAiImageMessage(response.data.message || 'Đã tạo mẫu AI. Chọn một mẫu để đính kèm yêu cầu.')
    } catch (generationError) {
      const code = generationError.response?.data?.code
      const knownMessages = {
        AI_GRADIO_TIMEOUT: 'Dịch vụ tạo ảnh quá thời gian chờ. Không tự gửi lại; hãy thử sau cooldown.',
        AI_IMAGE_DOWNLOAD_TIMEOUT: 'Máy chủ tải ảnh quá thời gian chờ. Hãy thử lại sau cooldown.',
        AI_QUOTA_EXHAUSTED: 'Hạn mức AI miễn phí trong ngày đã dùng hết. Vui lòng thử lại khi hạn mức được cấp lại.',
        AI_GENERATION_LIMIT: 'Tài khoản đã dùng lượt tạo thành công trong 24 giờ gần đây.',
        AI_GENERATION_COOLDOWN: 'Yêu cầu trước chưa tạo được ảnh. Hãy đợi hết thời gian giới hạn nội bộ trước khi thử lại.',
        AI_GENERATION_BUSY: 'Lượt tạo ảnh vẫn đang xử lý. Vui lòng chờ hoàn tất.',
        AI_NETWORK_ERROR: 'Không kết nối được dịch vụ tạo ảnh. Kiểm tra kết nối rồi thử lại sau cooldown.',
        AI_PROVIDER_TIMEOUT: 'Dịch vụ tạo ảnh quá thời gian chờ. Hãy thử lại sau cooldown.',
        AI_API_INFO_TIMEOUT: 'Dịch vụ tạo ảnh quá thời gian chờ. Hãy thử lại sau cooldown.',
        AI_PROVIDER_AUTH_FAILED: 'Dịch vụ tạo ảnh chưa được xác thực đúng cấu hình. Vui lòng báo cửa hàng.',
        AI_PROVIDER_REQUEST_REJECTED: 'Dịch vụ tạo ảnh từ chối yêu cầu. Chưa xác định mô tả là nguyên nhân; vui lòng thử lại sau hoặc báo cửa hàng.',
        AI_ACCESS_DENIED: 'Tài khoản dịch vụ hiện chưa có quyền dùng mô hình tạo ảnh.',
        AI_MODEL_PLAN_REQUIRED: 'Tài khoản hiện không được phép sử dụng mô hình tạo ảnh này.',
        AI_PROVIDER_BUSY: 'Dịch vụ tạo ảnh đang quá tải tạm thời. Vui lòng thử lại sau.',
        AI_PROVIDER_UNAVAILABLE: 'Dịch vụ tạo ảnh tạm thời không khả dụng. Vui lòng thử lại sau.',
        AI_RATE_LIMITED: 'Dịch vụ tạo ảnh đang giới hạn yêu cầu. Vui lòng đợi rồi thử lại.',
        AI_CLOUDFLARE_CONFIG_REQUIRED: 'Dịch vụ tạo ảnh chưa được cấu hình đầy đủ. Vui lòng báo cửa hàng.',
      }
      const message = knownMessages[code]
        || generationError.response?.data?.message
        || (generationError.code === 'ECONNABORTED' ? 'Yêu cầu tạo ảnh tới máy chủ quá thời gian chờ.' : '')
        || (!generationError.response ? 'Không kết nối được máy chủ tạo ảnh. Kiểm tra backend và mạng rồi thử lại sau cooldown.' : '')
        || generationError.message
        || 'Không thể tạo ảnh lúc này.'
      setAiImageError(code === 'AI_GENERATION_LIMIT' ? `${message} Bạn vẫn có thể gửi yêu cầu và ảnh tham khảo cho shop.` : message)
    } finally {
      aiImageLock.current = false
      setIsGeneratingImages(false)
    }
  }

  const handleImages = (event) => {
    const selectedFiles = Array.from(event.target.files || [])
    if (selectedFiles.length > 5) { const message = 'Vui lòng chọn tối đa 5 ảnh. Không ảnh nào bị bỏ tự động.'; setImageError(message); setError(message); return }
    const validFiles = []

    for (const file of selectedFiles) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        setImageError('Ảnh tham khảo chỉ chấp nhận JPG, JPEG, PNG hoặc WEBP.')
        setError('Ảnh tham khảo chỉ chấp nhận JPG, JPEG, PNG hoặc WEBP.')
        return
      }

      if (file.size > 5 * 1024 * 1024) {
        setImageError('Mỗi ảnh tham khảo tối đa 5MB.')
        setError('Mỗi ảnh tham khảo tối đa 5MB.')
        return
      }

      validFiles.push(file)
    }

    setError('')
    setImageError('')
    setImages(validFiles)
  }

  const validateForm = () => {
    if (imageError) return imageError
    if (!formData.title.trim()) return 'Vui lòng nhập tiêu đề yêu cầu.'
    if (!formData.description.trim()) return 'Vui lòng mô tả ý tưởng sản phẩm.'
    if (!formData.color.trim()) { document.querySelector('.lnm-extra')?.setAttribute('open', ''); return 'Vui lòng nhập màu sắc trong Tùy chỉnh thêm.' }
    if (!formData.size.trim()) { document.querySelector('.lnm-extra')?.setAttribute('open', ''); return 'Vui lòng nhập kích thước trong Tùy chỉnh thêm.' }
    if (Number(formData.quantity) < 1) return 'Số lượng phải lớn hơn hoặc bằng 1.'
    return ''
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (submitLock.current) return
    setMessage('')
    setError('')

    if (!localStorage.getItem('token')) {
      navigate('/login')
      return
    }

    const validationError = validateForm()
    if (validationError) {
      setError(validationError)
      return
    }

    try {
      submitLock.current = true
      setIsSubmitting(true)
      const request = await submitHandmade({ api, form: formData, images, aiPreviewId: selectedAiOption ? aiPreviewId : '', aiOptionIndex: selectedAiOption?.index, aiSelectionRequired: Boolean(selectedAiOption) })
      setMessage(`Gửi yêu cầu thành công: ${request.request_code}`)
      setFormData(initialForm)
      setImages([])
      setAiOptions([])
      setAiPreviewId('')
      setSelectedAiOption(null)
      navigate(`/custom-requests/${request.id}`)
    } catch (requestError) {
      setError(requestError.response?.data?.message || requestError.message || 'Không thể gửi yêu cầu. Vui lòng thử lại.')
    } finally {
      setIsSubmitting(false)
      submitLock.current = false
    }
  }

  return (
    <section className="custom-request-page custom-request-page--refined">
      <div className="container">
        <header className="custom-request-hero">
          <span className="section-eyebrow">Len Nhà Mình · Đặt riêng</span>
          <h1>Biến ý tưởng thành món len của riêng bạn</h1>
          <p>Chia sẻ điều bạn đang hình dung. Shop sẽ xem yêu cầu, gửi mẫu thiết kế và báo giá để bạn lựa chọn.</p>
        </header>

        {message && <div className="alert alert-success" role="status">{message}</div>}
        {error && <div className="alert alert-danger" role="alert">{error}</div>}

        <ol className="lnm-four-steps" aria-label="Bốn bước đặt riêng">
          {['Gửi yêu cầu', 'Nhận mẫu và báo giá', 'Xác nhận hoặc chỉnh sửa', 'Đặt hàng và giao hàng'].map((label, index) => (
            <li key={label} aria-current={index === 0 ? 'step' : undefined} className={index === 0 ? 'is-current' : ''}>
              <span>{index + 1}</span><strong>{label}</strong>
            </li>
          ))}
        </ol>

        <div className="custom-request-layout custom-request-layout--refined">
          <form className="custom-request-form custom-request-form--refined" onSubmit={handleSubmit}>
            <section className="request-form-section lnm-idea-ai" aria-labelledby="idea-ai-title">
              <div className="form-section-title"><span>AI</span><div><h2 id="idea-ai-title">Tạo mẫu từ ý tưởng</h2><p>Phân tích mô tả hoặc tạo tối đa 3 ảnh mẫu thật để bạn chọn gửi kèm yêu cầu.</p></div></div>
              <label className="request-field request-field--wide" htmlFor="idea-ai-description">
                <span>Mô tả ý tưởng</span>
                <textarea id="idea-ai-description" className="form-control" rows="3" maxLength="2000" value={ideaText} onChange={(event) => { setIdeaText(event.target.value); setIdeaAiError(''); setIdeaAiMessage(''); clearAiOptions() }} placeholder="Ví dụ: Tôi muốn một chiếc túi len màu kem, có hoa xanh nhỏ và quai đeo dài…" />
              </label>
              <div className="lnm-idea-ai__actions">
                <button type="button" className="btn btn-outline-custom" onClick={handleAnalyzeIdea} disabled={isAnalyzingIdea || isGeneratingImages || !ideaText.trim()}>{isAnalyzingIdea ? 'Đang phân tích…' : 'Phân tích ý tưởng'}</button>
                <button type="button" className="btn btn-primary-custom" onClick={handleGenerateAiImages} disabled={isAnalyzingIdea || isGeneratingImages || isSubmitting || !(formData.description.trim() || ideaText.trim())}>{isGeneratingImages ? 'Đang tạo tuần tự…' : 'Tạo tối đa 3 mẫu AI'}</button>
                <small>{ideaText.length}/2.000 ký tự · 1 lượt/24 giờ; có thể nhận 1–2 ảnh nếu hết quota.</small>
              </div>
              {ideaAiMessage && <p className="lnm-idea-ai__message" role="status">{ideaAiMessage}</p>}
              {ideaAiError && <p className="lnm-idea-ai__error" role="alert">{ideaAiError}</p>}
              {aiImageMessage && <p className="lnm-idea-ai__message" role="status">{aiImageMessage}</p>}
              {aiImageError && <p className="lnm-idea-ai__error" role="alert">{aiImageError}</p>}
              {isGeneratingImages && <p className="lnm-ai-progress" role="status">Đang tạo tối đa 3 mẫu tuần tự trên Cloudflare Workers AI. Có thể mất vài phút; không nhấn lại.</p>}
              {aiOptions.length > 0 && <div className="lnm-ai-options" aria-label="Mẫu AI để chọn">{aiOptions.map((option) => <article className={`lnm-ai-option${selectedAiOption?.index === option.index ? ' is-selected' : ''}`} key={option.index}>
                <img src={getImageSrc(option.image_url)} alt={`Mẫu thiết kế AI ${option.index + 1}`} loading="lazy" />
                <small>Mẫu {option.index + 1}{option.seed ? ` · seed ${option.seed}` : ''}</small>
                <button type="button" className="btn btn-outline-custom" disabled={isSubmitting} aria-pressed={selectedAiOption?.index === option.index} onClick={() => { setSelectedAiOption(option); setAiImageError(''); setAiImageMessage(`Đã chọn mẫu ${option.index + 1}; ảnh sẽ được lưu cùng yêu cầu khi bạn gửi biểu mẫu.`) }}>{selectedAiOption?.index === option.index ? 'Đã chọn mẫu này' : 'Chọn mẫu này'}</button>
              </article>)}</div>}
              <small className="lnm-ai-privacy">Mô tả được gửi tới Cloudflare Workers AI để tạo mẫu. Ảnh tham khảo gốc được giữ để gửi cùng yêu cầu cho shop; mẫu AI bạn chọn cũng được đính kèm khi gửi.</small>
            </section>
            <section className="request-form-section">
              <div className="form-section-title"><span>01</span><div><h2>Chọn sản phẩm và kể ý tưởng</h2><p>Chọn loại món len bạn muốn đặt làm.</p></div></div>
              <div className="lnm-category-grid">
                {productTypes.map((type) => (
                  <button type="button" key={type} className={`lnm-category${formData.product_type === type ? ' selected' : ''}`} aria-pressed={formData.product_type === type} onClick={() => { ideaTouchedFields.current.add('product_type'); setFormData(value => ({ ...value, product_type: type })); clearAiOptions() }}>
                    <img src={categoryImage(type)} alt="" loading="lazy" onError={event => { event.currentTarget.onerror = null; event.currentTarget.src = '/images/about-finished-products.png' }} />
                    <strong>{type === 'Túi len' ? 'Túi xách' : type === 'Thú len' ? 'Thú bông' : type}</strong>
                    {formData.product_type === type && <span className="lnm-category-check" aria-hidden="true">✓</span>}
                  </button>
                ))}
              </div>
              <p className="lnm-category-hint">Ảnh minh họa sản phẩm len từ cửa hàng.</p>

              <div className="request-form-fields">
                <label className="request-field request-field--wide" htmlFor="title">
                  <span>Đặt tên cho yêu cầu <b>*</b></span>
                  <input className="form-control" id="title" name="title" required value={formData.title} onChange={handleChange} placeholder="Ví dụ: Túi len hoa cúc màu kem" />
                </label>
                <label className="request-field request-field--wide" htmlFor="description">
                  <span>Mô tả ý tưởng <b>*</b></span>
                  <textarea className="form-control" id="description" name="description" required rows="4" value={formData.description} onChange={handleChange} placeholder="Mô tả kiểu dáng, họa tiết hoặc cảm hứng bạn yêu thích…" />
                </label>
              </div>
            </section>

            <section className="request-form-section request-form-section--attachments">
              <div className="form-section-title"><span>02</span><div><h2>Ảnh tham khảo</h2><p>Thêm hình ảnh giúp shop hiểu ý tưởng của bạn hơn.</p></div></div>
              <label className="request-upload-box" htmlFor="images">
                <span className="request-upload-icon" aria-hidden="true">＋</span>
                <span><strong>Chọn ảnh tham khảo</strong><small>JPG, PNG hoặc WEBP · tối đa 5 ảnh · 5 MB mỗi ảnh</small></span>
                <input id="images" name="images" type="file" multiple aria-describedby="handmade-reference-hint" accept=".jpg,.jpeg,.png,.webp" onChange={handleImages} />
              </label>
              <small className="form-hint" id="handmade-reference-hint">Ảnh sẽ được gửi kèm yêu cầu để shop tham khảo.</small>
              {previews.length > 0 && <div className="request-image-preview request-image-preview--refined">
                {previews.map(image => <figure key={image.url}><img src={image.url} alt={image.name} /><figcaption>{image.name}</figcaption></figure>)}
              </div>}
            </section>

            <details className="lnm-extra request-extra-details">
              <summary><span className="lnm-extra-number">03</span><span><strong>Tùy chỉnh thêm</strong><small>Màu sắc, kích thước, số lượng và thời gian mong muốn</small></span></summary>
              <p className="request-extra-hint">Màu sắc và kích thước giúp shop tư vấn đúng sản phẩm bạn cần.</p>
              <div className="request-form-fields request-form-fields--extra">
                <label className="request-field" htmlFor="color"><span>Màu sắc mong muốn <b>*</b></span><input className="form-control" id="color" name="color" required value={formData.color} onChange={handleChange} placeholder="Trắng và xanh sage" /></label>
                <label className="request-field" htmlFor="size"><span>Kích thước <b>*</b></span><input className="form-control" id="size" name="size" required value={formData.size} onChange={handleChange} placeholder="Khoảng 20 × 15 cm" /></label>
                <label className="request-field" htmlFor="quantity"><span>Số lượng <b>*</b></span><input className="form-control" id="quantity" name="quantity" type="number" min="1" max="10000" step="1" required value={formData.quantity} onChange={handleChange} /></label>
                <label className="request-field" htmlFor="expected_budget"><span>Ngân sách dự kiến <small>(không bắt buộc)</small></span><input className="form-control" id="expected_budget" name="expected_budget" type="number" min="0" value={formData.expected_budget} onChange={handleChange} placeholder="200000" /></label>
                <label className="request-field" htmlFor="desired_date"><span>Ngày mong muốn nhận <small>(không bắt buộc)</small></span><input className="form-control" id="desired_date" name="desired_date" type="date" value={formData.desired_date} onChange={handleChange} /></label>
              </div>
            </details>

            <div className="custom-request-actions custom-request-actions--refined">
              <button className="btn btn-primary-custom" type="submit" disabled={isSubmitting}>{isSubmitting ? 'Đang gửi yêu cầu…' : 'Gửi yêu cầu đặt riêng'}</button>
              <Link className="btn btn-outline-custom" to="/my-custom-requests">Yêu cầu của tôi</Link>
              <small>Yêu cầu chưa phải đơn hàng. Shop sẽ gửi mẫu và báo giá để bạn xác nhận.</small>
            </div>
          </form>

          <aside className="custom-request-note custom-request-note--refined">
            <span className="request-note-eyebrow">Quy trình đặt riêng</span>
            <h2>Từng bước cùng shop</h2>
            <ol className="custom-request-steps">
              {[
                ['Gửi yêu cầu', 'Chia sẻ sản phẩm, ý tưởng và ảnh tham khảo.'],
                ['Nhận mẫu và báo giá', 'Shop gửi đề xuất để bạn xem cùng chi phí.'],
                ['Xác nhận hoặc chỉnh sửa', 'Bạn chọn mẫu, đồng ý giá hoặc góp ý.'],
                ['Đặt hàng và giao hàng', 'Đơn được tạo sau khi bạn xác nhận báo giá.'],
              ].map(([title, text], index) => <li className={index === 0 ? 'is-current' : ''} key={title}><span>{index + 1}</span><div><strong>{title}</strong><small>{text}</small></div></li>)}
            </ol>
            <div className="request-summary-card">
              <span>Yêu cầu của bạn</span>
              <strong>{formData.product_type === 'Túi len' ? 'Túi xách' : formData.product_type === 'Thú len' ? 'Thú bông' : formData.product_type}</strong>
              <small>{formData.quantity || 1} sản phẩm{formData.color ? ` · ${formData.color}` : ''}</small>
              <small>{images.length ? `${images.length} ảnh tham khảo đã chọn` : 'Chưa chọn ảnh tham khảo'}</small>
            </div>
          </aside>
        </div>
      </div>
    </section>
  )
}

export default CustomRequest
