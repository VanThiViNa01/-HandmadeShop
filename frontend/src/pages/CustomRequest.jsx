import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../services/api'
import { submitHandmade } from '../services/handmadeSubmit'
import { resizeAiTestReference } from '../utils/resizeAiTestReference'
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
  const [selectedReferenceIndex, setSelectedReferenceIndex] = useState(null)
  const [aiOptions, setAiOptions] = useState([])
  const [aiPreviewId, setAiPreviewId] = useState('')
  const [selectedAiOption, setSelectedAiOption] = useState(null)
  const [isGeneratingImages, setIsGeneratingImages] = useState(false)
  const [aiImageError, setAiImageError] = useState('')
  const [aiImageMessage, setAiImageMessage] = useState('')
  const [imageError, setImageError] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [aiQuota, setAiQuota] = useState(null)
  const [needProducts, setNeedProducts] = useState([])
  const [needLoading, setNeedLoading] = useState(false)
  const [needMessage, setNeedMessage] = useState('')
  const submitLock = useRef(false)
  const aiImageLock = useRef(false)
  const aiDesignRevision = useRef(0)

  const previews = useMemo(
    () => images.map((file, index) => ({ file, index, name: file.name, url: URL.createObjectURL(file) })),
    [images],
  )
  useEffect(() => () => previews.forEach(image => URL.revokeObjectURL(image.url)), [previews])
  useEffect(() => {
    let mounted = true
    api.get('/custom-requests/ai-design-previews/quota')
      .then(response => {
        const quota = response.data?.data
        if (mounted && Number.isInteger(quota?.remaining) && Number.isInteger(quota?.max)) setAiQuota(quota)
      })
      .catch(() => {})
    return () => { mounted = false }
  }, [])

  const refreshAiQuota = async () => {
    try {
      const response = await api.get('/custom-requests/ai-design-previews/quota')
      const quota = response.data?.data
      if (Number.isInteger(quota?.remaining) && Number.isInteger(quota?.max)) setAiQuota(quota)
    } catch {
      // Quota display is informational; generation and request submission use server-side checks.
    }
  }

  const handleChange = (event) => {
    const { name, value } = event.target
    setFormData((current) => ({ ...current, [name]: value }))
    if (['product_type', 'description', 'color', 'size'].includes(name)) clearAiOptions()
    if (['product_type', 'title', 'description', 'color', 'size', 'expected_budget'].includes(name)) {
      setNeedProducts([])
      setNeedMessage('')
    }
  }

  const handleFindExistingProducts = async () => {
    const query = [formData.product_type, formData.title, formData.description, formData.color, formData.size].filter(Boolean).join(' ').trim().slice(0, 500)
    if (query.length < 2 || needLoading) return
    setNeedLoading(true)
    setNeedMessage('')
    setNeedProducts([])
    try {
      const response = await api.get('/recommendations/by-need', { params: { query, budget: formData.expected_budget || undefined } })
      const data = Array.isArray(response.data?.data) ? response.data.data : []
      setNeedProducts(data)
      setNeedMessage(data.length ? '' : 'Chưa tìm thấy sản phẩm có sẵn phù hợp. Bạn vẫn có thể gửi yêu cầu handmade riêng.')
    } catch (requestError) {
      setNeedMessage(requestError.response?.data?.message || 'Chưa thể tìm sản phẩm phù hợp lúc này. Bạn vẫn có thể gửi yêu cầu handmade riêng.')
    } finally {
      setNeedLoading(false)
    }
  }

  const clearAiOptions = () => {
    aiDesignRevision.current += 1
    setAiOptions([])
    setAiPreviewId('')
    setSelectedAiOption(null)
    setAiImageMessage('')
    setAiImageError('')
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
    setSelectedReferenceIndex(validFiles.length ? 0 : null)
    clearAiOptions()
  }

  const handleRemoveImage = (removeIndex) => {
    setImages((current) => current.filter((_image, index) => index !== removeIndex))
    setSelectedReferenceIndex((current) => {
      if (current === null) return null
      if (current === removeIndex) return images.length <= 1 ? null : Math.min(removeIndex, images.length - 2)
      return current > removeIndex ? current - 1 : current
    })
    clearAiOptions()
  }

  const handleGenerateAiImages = async () => {
    if (aiImageLock.current || isSubmitting) return
    const description = formData.description.trim()
    setAiImageError('')
    setAiImageMessage('')
    clearAiOptions()
    if (!description) { setAiImageError('Nhập mô tả chi tiết trước khi tạo mẫu.'); return }
    if (description.length > 2000) { setAiImageError('Mô tả tối đa 2.000 ký tự để tạo mẫu.'); return }
    if (!localStorage.getItem('token')) { navigate('/login'); return }

    aiImageLock.current = true
    setIsGeneratingImages(true)
    const requestRevision = aiDesignRevision.current
    try {
      const payload = new FormData()
      payload.append('description', description)
      payload.append('product_type', formData.product_type)
      payload.append('color', formData.color)
      payload.append('size', formData.size)
      if (selectedReferenceIndex !== null && images[selectedReferenceIndex]) {
        const aiReference = await resizeAiTestReference(images[selectedReferenceIndex])
        payload.append('reference', aiReference)
      }
      const response = await api.post('/custom-requests/ai-design-previews', payload)
      if (requestRevision !== aiDesignRevision.current) {
        setAiImageError('Thông tin hoặc ảnh tham khảo đã thay đổi trong lúc tạo mẫu. Hãy tạo lại để tránh chọn nhầm thiết kế.')
        return
      }
      const result = response.data?.data
      if (!result?.preview_id || !Array.isArray(result.options) || result.options.length < 1 || result.options.length > 3) {
        throw new Error('Dịch vụ chưa trả về mẫu ảnh hợp lệ. Vui lòng thử lại sau.')
      }
      setAiPreviewId(result.preview_id)
      setAiOptions(result.options)
      setAiQuota(current => current ? {
        ...current,
        used: Math.min(current.max, (current.used || 0) + 1),
        remaining: Math.max(0, current.remaining - 1),
      } : current)
      void refreshAiQuota()
      setAiImageMessage(result.partial
        ? `Đã tạo được ${result.options.length} mẫu. Bạn có thể chọn một mẫu hoặc bỏ qua.`
        : 'Đã tạo 3 mẫu mới theo mô tả và ảnh tham khảo của bạn.')
    } catch (generationError) {
      const code = generationError.response?.data?.code
      if (generationError.response?.data?.quota) setAiQuota(generationError.response.data.quota)
      else if (code === 'AI_GENERATION_LIMIT') setAiQuota(current => current ? { ...current, used: current.max, remaining: 0 } : { used: 3, remaining: 0, max: 3, windowHours: 24 })
      const messages = {
        AI_GENERATION_DISABLED: 'Tính năng tạo mẫu AI hiện chưa khả dụng. Bạn vẫn có thể gửi yêu cầu cho shop.',
        AI_GENERATION_LIMIT: 'Bạn đã dùng đủ 3 lượt tạo mẫu AI trong 24 giờ. Hãy thử lại khi có lượt mới; bạn vẫn có thể gửi yêu cầu cho shop.',
        AI_GENERATION_COOLDOWN: 'Lượt AI trước gặp lỗi. Vui lòng đợi vài phút rồi thử lại, hoặc gửi yêu cầu không dùng AI.',
        AI_GENERATION_BUSY: 'Đang có lượt tạo ảnh xử lý. Vui lòng đợi hoàn tất.',
        AI_QUOTA_APPROVAL_REQUIRED: 'Dịch vụ AI chưa sẵn sàng. Bạn vẫn có thể gửi yêu cầu cho shop.',
        AI_PROVIDER_LIMIT: 'Dịch vụ tạo ảnh đang giới hạn lượt. Hãy thử lại sau hoặc gửi yêu cầu không dùng AI.',
        AI_QUOTA_EXHAUSTED: 'Hạn mức tạo ảnh hiện đã hết. Bạn vẫn có thể gửi yêu cầu cho shop.',
        AI_PROVIDER_TIMEOUT: 'Dịch vụ tạo ảnh phản hồi quá lâu. Hãy thử lại sau hoặc gửi yêu cầu không dùng AI.',
        AI_REFERENCE_INVALID: 'Ảnh tham khảo không hợp lệ. Hãy chọn ảnh JPG, PNG hoặc WEBP khác.',
        AI_REFERENCE_RESIZE_REQUIRED: 'Không thể chuẩn bị ảnh tham khảo. Hãy thử ảnh khác hoặc gửi yêu cầu không dùng AI.',
      }
      setAiImageError(messages[code] || generationError.response?.data?.message || generationError.message || 'Chưa thể tạo mẫu lúc này. Bạn vẫn có thể gửi yêu cầu cho shop.')
    } finally {
      aiImageLock.current = false
      setIsGeneratingImages(false)
    }
  }

  const handleSelectAiOption = (option) => {
    setSelectedAiOption(option)
    setAiImageError('')
    setAiImageMessage(`Đã chọn mẫu ${option.index + 1}. Mẫu này sẽ được đính kèm làm ý tưởng tham khảo.`)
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
      setSelectedReferenceIndex(null)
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
          <h1>Đặt handmade theo yêu cầu</h1>
          <p>Chia sẻ điều bạn đang hình dung. Shop sẽ xem yêu cầu, gửi mẫu thiết kế và báo giá để bạn lựa chọn.</p>
        </header>

        {message && <div className="alert alert-success" role="status">{message}</div>}
        {error && <div className="alert alert-danger" role="alert">{error}</div>}

        <div className="custom-request-layout custom-request-layout--refined">
          <form id="custom-request-form" className="custom-request-form custom-request-form--refined" onSubmit={handleSubmit}>
            <section className="request-form-section lnm-product-section">
              <div className="form-section-title"><span>01</span><div><h2>Thông tin sản phẩm</h2><p>Cho shop biết món len bạn muốn đặt và những chi tiết cần giữ.</p></div></div>
              <div className="lnm-category-grid">
                {productTypes.map((type) => (
                  <button type="button" key={type} className={`lnm-category${formData.product_type === type ? ' selected' : ''}`} aria-pressed={formData.product_type === type} disabled={isGeneratingImages} onClick={() => { setFormData(value => ({ ...value, product_type: type })); clearAiOptions() }}>
                    <strong>{type === 'Túi len' ? 'Túi xách' : type === 'Thú len' ? 'Thú bông' : type}</strong>
                    {formData.product_type === type && <span className="lnm-category-check" aria-hidden="true">✓</span>}
                  </button>
                ))}
              </div>

              <div className="request-form-fields">
                <label className="request-field" htmlFor="title">
                  <span>Tên yêu cầu <b>*</b></span>
                  <input className="form-control" id="title" name="title" required value={formData.title} onChange={handleChange} placeholder="Ví dụ: Túi len hoa cúc" />
                </label>
                <label className="request-field" htmlFor="color">
                  <span>Màu sắc mong muốn <b>*</b></span>
                  <input className="form-control" id="color" name="color" required value={formData.color} disabled={isGeneratingImages} onChange={handleChange} placeholder="Trắng kem, xanh sage" />
                </label>
                <label className="request-field" htmlFor="size">
                  <span>Kích thước <b>*</b></span>
                  <input className="form-control" id="size" name="size" required value={formData.size} disabled={isGeneratingImages} onChange={handleChange} placeholder="Khoảng 20 × 15 cm" />
                </label>
                <label className="request-field" htmlFor="quantity">
                  <span>Số lượng <b>*</b></span>
                  <input className="form-control" id="quantity" name="quantity" type="number" min="1" max="10000" step="1" required value={formData.quantity} onChange={handleChange} />
                </label>
                <label className="request-field request-field--wide" htmlFor="description">
                  <span>Mô tả chi tiết <b>*</b></span>
                  <textarea className="form-control" id="description" name="description" required rows="4" value={formData.description} disabled={isGeneratingImages} onChange={handleChange} placeholder="Mô tả kiểu dáng, họa tiết, chất liệu hoặc cảm hứng bạn yêu thích…" />
                </label>
                <div className="request-field request-field--wide request-need-search">
                  <button type="button" className="btn btn-outline-custom" onClick={handleFindExistingProducts} disabled={needLoading || !formData.description.trim()}>
                    {needLoading ? 'Đang tìm sản phẩm…' : 'Tìm sản phẩm có sẵn phù hợp'}
                  </button>
                  {needMessage && <p role="status">{needMessage}</p>}
                  {needProducts.length > 0 && <div className="request-need-results" aria-label="Sản phẩm có thể phù hợp với yêu cầu">
                    {needProducts.slice(0, 4).map((product) => <Link to={`/products/${product.id}`} key={product.id}>
                      {product.image_url ? <img src={getImageSrc(product.image_url)} alt="" loading="lazy" /> : <span className="request-need-placeholder">Len</span>}
                      <span><strong>{product.name}</strong><small>{Number(product.price || 0).toLocaleString('vi-VN')}đ</small></span>
                    </Link>)}
                  </div>}
                  {needProducts.length > 0 && <small className="request-need-note">Gợi ý từ sản phẩm đang bán. Mẫu thiết kế và báo giá handmade vẫn do shop gửi riêng.</small>}
                </div>
              </div>
            </section>

            <section className="request-form-section request-form-section--attachments lnm-reference-section">
              <div className="form-section-title"><span>02</span><div><h2>Ảnh tham khảo <small>(không bắt buộc)</small></h2><p>Thêm tối đa 5 ảnh để shop hiểu rõ hình dung của bạn.</p></div></div>
              <label className="request-upload-box" htmlFor="images">
                <span className="request-upload-icon" aria-hidden="true">＋</span>
                <span><strong>Chọn ảnh từ thiết bị</strong><small>JPG, PNG hoặc WEBP · tối đa 5 ảnh · 5 MB mỗi ảnh</small></span>
                <input id="images" name="images" type="file" multiple disabled={isGeneratingImages} accept=".jpg,.jpeg,.png,.webp" onChange={handleImages} />
              </label>
              {previews.length > 0 && <div className="request-image-preview request-image-preview--refined">
                {previews.map((image) => <figure key={image.url}>
                  <img src={image.url} alt={image.name} />
                  <figcaption title={image.name}>{image.name}</figcaption>
                  <button type="button" className={`lnm-reference-select${selectedReferenceIndex === image.index ? ' is-selected' : ''}`} aria-pressed={selectedReferenceIndex === image.index} disabled={isGeneratingImages} onClick={() => { setSelectedReferenceIndex(image.index); clearAiOptions() }}>
                    {selectedReferenceIndex === image.index ? 'Đang dùng cho AI' : 'Dùng ảnh này cho AI'}
                  </button>
                  <button type="button" className="lnm-reference-remove" aria-label={`Xóa ảnh ${image.name}`} disabled={isGeneratingImages} onClick={() => handleRemoveImage(image.index)}>Xóa ảnh</button>
                </figure>)}
              </div>}
              {images.length > 0 && <button type="button" className="lnm-reference-text-only" aria-pressed={selectedReferenceIndex === null} disabled={isGeneratingImages} onClick={() => { setSelectedReferenceIndex(null); clearAiOptions() }}>Tạo mẫu từ mô tả, không dùng ảnh</button>}
            </section>

            <section className="request-form-section lnm-ai-section" aria-labelledby="customer-ai-title">
              <div className="form-section-title"><span>03</span><div><h2 id="customer-ai-title">AI gợi ý thiết kế <small>(không bắt buộc)</small></h2></div></div>
              <div className="lnm-ai-create-row">
                <span>{selectedReferenceIndex === null ? 'Đang tạo từ mô tả' : `Đang dùng ảnh tham khảo ${selectedReferenceIndex + 1}`}</span>
                <span className={`lnm-ai-quota${aiQuota?.remaining === 0 ? ' is-empty' : ''}`} aria-live="polite">
                  {aiQuota ? `Còn ${aiQuota.remaining}/${aiQuota.max} lượt trong 24 giờ` : 'Đang kiểm tra số lượt…'}
                </span>
                <button type="button" className="btn btn-primary-custom" onClick={handleGenerateAiImages} disabled={isGeneratingImages || isSubmitting || !formData.description.trim() || aiQuota?.remaining === 0}>
                  {isGeneratingImages ? 'Đang tạo 3 mẫu…' : 'Tạo 3 mẫu thiết kế'}
                </button>
              </div>
              {isGeneratingImages && <p className="lnm-ai-progress" role="status">Đang tạo tuần tự tối đa 3 mẫu. Vui lòng chờ hoàn tất.</p>}
              {aiImageMessage && <p className="lnm-idea-ai__message" role="status">{aiImageMessage}</p>}
              {aiImageError && <p className="lnm-idea-ai__error" role="alert">{aiImageError}</p>}
              {aiOptions.length > 0 && <div className="lnm-ai-options" aria-label="Mẫu thiết kế AI mới">
                    {aiOptions.map((option) => <article className={`lnm-ai-option${selectedAiOption?.index === option.index ? ' is-selected' : ''}`} key={option.index}>
                      <img src={getImageSrc(option.image_url)} alt={`Mẫu thiết kế ${option.index + 1}`} loading="lazy" />
                      <div className="lnm-ai-option-caption"><strong>Mẫu {option.index + 1}</strong><small>Ý tưởng tham khảo</small></div>
                      <button type="button" className="btn btn-outline-custom" aria-pressed={selectedAiOption?.index === option.index} disabled={isSubmitting} onClick={() => handleSelectAiOption(option)}>
                        {selectedAiOption?.index === option.index ? 'Đã chọn' : 'Chọn mẫu'}
                      </button>
                    </article>)}
                  </div>}
              <small className="lnm-ai-privacy">Mẫu AI chỉ để tham khảo ý tưởng. Shop sẽ gửi mẫu thiết kế chính thức cùng báo giá để bạn xác nhận.</small>
            </section>

            <details className="lnm-extra request-extra-details">
              <summary><span className="lnm-extra-number">+</span><span><strong>Thông tin thêm</strong><small>Ngân sách và ngày mong muốn</small></span></summary>
              <div className="request-form-fields request-form-fields--extra">
                <label className="request-field" htmlFor="expected_budget"><span>Ngân sách dự kiến <small>(không bắt buộc)</small></span><input className="form-control" id="expected_budget" name="expected_budget" type="number" min="0" value={formData.expected_budget} onChange={handleChange} placeholder="200000" /></label>
                <label className="request-field" htmlFor="desired_date"><span>Ngày mong muốn nhận <small>(không bắt buộc)</small></span><input className="form-control" id="desired_date" name="desired_date" type="date" value={formData.desired_date} onChange={handleChange} /></label>
              </div>
            </details>

          </form>

          <aside className="custom-request-note custom-request-note--refined lnm-request-review">
            <span className="request-note-eyebrow">Trước khi gửi</span>
            <h2>Tóm tắt yêu cầu</h2>
            <div className="request-summary-card">
              <span>Sản phẩm</span>
              <strong>{formData.product_type === 'Túi len' ? 'Túi xách' : formData.product_type === 'Thú len' ? 'Thú bông' : formData.product_type}</strong>
              <small>{formData.title.trim() || 'Chưa đặt tên yêu cầu'}</small>
              <small>{formData.color || 'Chưa chọn màu'} · {formData.size || 'Chưa chọn kích thước'}</small>
              <small>Số lượng: {formData.quantity || 1}</small>
              {formData.description && <p>{formData.description}</p>}
              <div className="lnm-review-images">
                {previews.map((image) => <img key={image.url} src={image.url} alt={`Ảnh tham khảo: ${image.name}`} title={image.name} />)}
                {selectedAiOption && <img className="is-ai" src={getImageSrc(selectedAiOption.image_url)} alt={`Mẫu AI ${selectedAiOption.index + 1} đã chọn`} title={`Mẫu AI ${selectedAiOption.index + 1} đã chọn`} />}
              </div>
              {!images.length && !selectedAiOption && <small>Ảnh tham khảo và mẫu AI không bắt buộc.</small>}
              {selectedAiOption && <small>Đã chọn mẫu AI {selectedAiOption.index + 1} · ảnh sẽ được gửi kèm yêu cầu.</small>}
            </div>
            <p className="lnm-request-review-note">Shop sẽ xem yêu cầu và gửi mẫu thiết kế cùng báo giá để bạn xác nhận.</p>
            <button className="btn btn-primary-custom lnm-request-submit" type="submit" form="custom-request-form" disabled={isSubmitting}>{isSubmitting ? 'Đang gửi yêu cầu…' : 'Gửi yêu cầu'}</button>
            <Link className="lnm-request-list-link" to="/my-custom-requests">Xem yêu cầu của tôi</Link>
          </aside>
        </div>
      </div>
    </section>
  )
}

export default CustomRequest
