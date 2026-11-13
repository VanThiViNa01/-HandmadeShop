import { useEffect, useMemo, useState } from 'react'
import api from '../services/api'

const API_ORIGIN = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace('/api', '')
const getImageSrc = (url) => url?.startsWith('http') ? url : `${API_ORIGIN}${url}`

const formatDateTime = (value) => {
  if (!value) return ''

  return new Date(value).toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

function DesignSamples({ requestId, requestStatus, adminView = false, onChanged, hideAdminUpload = false, heading = 'Mẫu thiết kế', combinedQuotation = null, refreshKey = 0 }) {
  const [samples, setSamples] = useState([])
  const [note, setNote] = useState('')
  const [image, setImage] = useState(null)
  const [revisionContent, setRevisionContent] = useState('')
  const [activeRevisionSampleId, setActiveRevisionSampleId] = useState(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const latestSample = useMemo(
    () => samples.length > 0 ? samples[samples.length - 1] : null,
    [samples],
  )

  const loadSamples = async () => {
    const response = await api.get(`/custom-requests/${requestId}/design-samples`)
    setSamples(response.data.data || [])
  }

  useEffect(() => {
    loadSamples()
      .catch((requestError) => {
        setError(requestError.response?.data?.message || 'Không thể tải mẫu thiết kế.')
      })
      .finally(() => setIsLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, refreshKey])

  const refreshAll = async () => {
    await loadSamples()
    if (onChanged) {
      await onChanged()
    }
  }

  const handleImageChange = (event) => {
    const file = event.target.files?.[0]
    if (!file) {
      setImage(null)
      return
    }

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Ảnh mẫu chỉ chấp nhận JPG, JPEG, PNG hoặc WEBP.')
      event.target.value = ''
      return
    }

    if (file.size > 5 * 1024 * 1024) {
      setError('Ảnh mẫu tối đa 5MB.')
      event.target.value = ''
      return
    }

    setError('')
    setImage(file)
  }

  const uploadSample = async (event) => {
    event.preventDefault()
    setMessage('')
    setError('')

    if (!image) {
      setError('Vui lòng chọn ảnh mẫu thiết kế.')
      return
    }

    const payload = new FormData()
    payload.append('image', image)
    payload.append('note', note)

    try {
      setIsSubmitting(true)
      const response = await api.post(`/custom-requests/admin/${requestId}/design-samples`, payload, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      setMessage(response.data.message || 'Gửi mẫu thiết kế thành công.')
      setNote('')
      setImage(null)
      await refreshAll()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể gửi mẫu thiết kế.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const approveSample = async (sampleId) => {
    const confirmed = window.confirm('Bạn xác nhận đồng ý với mẫu thiết kế này?')
    if (!confirmed) return

    try {
      setMessage('')
      setError('')
      const response = await api.post(`/custom-requests/${requestId}/design-samples/${sampleId}/approve`)
      setMessage(response.data.message || 'Duyệt mẫu thiết kế thành công.')
      await refreshAll()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể duyệt mẫu thiết kế.')
    }
  }

  const sendRevision = async (sampleId) => {
    const content = revisionContent.trim()
    if (!content) {
      setError('Vui lòng nhập nội dung cần chỉnh sửa.')
      return
    }

    try {
      setMessage('')
      setError('')
      const response = await api.post(`/custom-requests/${requestId}/design-samples/${sampleId}/revision`, {
        content,
      })
      setMessage(response.data.message || 'Đã gửi yêu cầu chỉnh sửa mẫu.')
      setRevisionContent('')
      setActiveRevisionSampleId(null)
      await refreshAll()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể gửi yêu cầu chỉnh sửa.')
    }
  }

  const confirmCombinedOffer = async () => {
    if (!combinedQuotation?.id || combinedQuotation.status !== 'sent') return
    if (!window.confirm('Bạn xác nhận đồng ý với cả mẫu thiết kế và báo giá này?')) return
    setMessage('')
    setError('')
    setIsSubmitting(true)
    try {
      await api.post(`/custom-requests/${requestId}/combined-offers/${combinedQuotation.id}/confirm`)
      setMessage('Đã xác nhận mẫu thiết kế và báo giá. Yêu cầu đang chuyển sang bước tạo đơn.')
      await refreshAll()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể xác nhận mẫu và báo giá.')
    } finally { setIsSubmitting(false) }
  }

  const sendCombinedRevision = async (sampleId) => {
    const content = revisionContent.trim()
    if (!content) { setError('Vui lòng nhập nội dung cần chỉnh sửa.'); return }
    setMessage('')
    setError('')
    setIsSubmitting(true)
    try {
      await api.post(`/custom-requests/${requestId}/combined-offers/${combinedQuotation.id}/revision`, { content })
      setMessage('Đã gửi yêu cầu chỉnh sửa mẫu và báo giá cho shop.')
      setRevisionContent('')
      setActiveRevisionSampleId(null)
      await refreshAll()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể gửi yêu cầu chỉnh sửa.')
    } finally { setIsSubmitting(false) }
  }

  const canCustomerAct = (sample) => (
    !adminView &&
    latestSample &&
    Number(latestSample.id) === Number(sample.id) &&
    sample.status === 'pending' &&
    requestStatus === 'waiting_design_approval'
  )

  return (
    <section className="design-samples-card legacy-sample-history">
      <div className="request-chat-header">
        <h2>{combinedQuotation?.design_sample_id ? 'Mẫu thiết kế và báo giá' : heading}</h2>
        <span>{samples.length} mẫu</span>
      </div>

      {message && <div className="alert alert-success">{message}</div>}
      {error && <div className="alert alert-danger">{error}</div>}

      {adminView && !hideAdminUpload && (
        <form className="design-upload-form" onSubmit={uploadSample}>
          <div>
            <label className="form-label" htmlFor="design_image">Ảnh mẫu</label>
            <input
              className="form-control"
              id="design_image"
              type="file"
              accept=".jpg,.jpeg,.png,.webp"
              onChange={handleImageChange}
            />
          </div>
          <div>
            <label className="form-label" htmlFor="design_note">Ghi chú</label>
            <textarea
              className="form-control"
              id="design_note"
              rows="3"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Mẫu móc khóa mèo trắng, áo xanh nhạt..."
            ></textarea>
          </div>
          <button className="btn btn-primary-custom" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Đang gửi...' : 'Gửi mẫu cho khách'}
          </button>
        </form>
      )}

      {isLoading && <p className="chat-empty">Đang tải mẫu thiết kế...</p>}

      {!isLoading && samples.length === 0 && (
        <p className="chat-empty">Chưa có mẫu thiết kế nào.</p>
      )}

      <div className="design-sample-list">
        {samples.map((sample) => (
          <article className="design-sample-item" key={sample.id}>
            <div className="design-sample-image">
              <img src={getImageSrc(sample.image_url)} alt={`Mẫu thiết kế #${sample.version}`} />
            </div>

            <div className="design-sample-content">
              <div className="design-sample-title">
                <h3>Mẫu thiết kế #{sample.version}</h3>
                <span className={`status-pill sample-status-${sample.status}`}>
                  {sample.status_label}
                </span>
              </div>

              <p><strong>Ghi chú:</strong> {sample.note || 'Không có ghi chú.'}</p>
              <p><strong>Ngày gửi:</strong> {formatDateTime(sample.created_at)}</p>

              {combinedQuotation?.design_sample_id && Number(combinedQuotation.design_sample_id) === Number(sample.id) && (
                <div className="legacy-combined-customer-quote">
                  <span className="section-eyebrow">Báo giá đi kèm mẫu này</span>
                  <div><span>Đơn giá × số lượng</span><strong>{Number(combinedQuotation.unit_price).toLocaleString('vi-VN')} đ × {combinedQuotation.quantity}</strong></div>
                  <div><span>Tổng tiền hàng</span><strong>{Number(combinedQuotation.subtotal).toLocaleString('vi-VN')} đ</strong></div>
                  <div><span>Phí vận chuyển</span><strong>{Number(combinedQuotation.shipping_fee).toLocaleString('vi-VN')} đ</strong></div>
                  <div><span>Tổng thanh toán</span><strong>{Number(combinedQuotation.total_amount).toLocaleString('vi-VN')} đ</strong></div>
                  <div><span>Cọc dự kiến 50%</span><strong>{Math.round(Number(combinedQuotation.subtotal) * 0.5).toLocaleString('vi-VN')} đ</strong></div>
                  {combinedQuotation.completion_days && <div><span>Thời gian dự kiến</span><strong>{combinedQuotation.completion_days} ngày</strong></div>}
                  <p>Trạng thái báo giá: <strong>{combinedQuotation.status_label}</strong></p>
                  {combinedQuotation.note && <p className="legacy-combined-customer-note">{combinedQuotation.note}</p>}
                  {combinedQuotation.status === 'confirmed' && <p className="legacy-combined-confirmed-note" role="status">Shop đã nhận xác nhận mẫu và báo giá. Đơn hàng sẽ hiển thị tại đây sau khi được tạo.</p>}
                </div>
              )}

              {sample.revisions?.length > 0 && (
                <div className="revision-note-list">
                  <strong>Yêu cầu chỉnh sửa:</strong>
                  {sample.revisions.map((revision) => (
                    <div className="revision-note" key={revision.id}>
                      <p>{revision.content}</p>
                      <time>{formatDateTime(revision.created_at)}</time>
                    </div>
                  ))}
                </div>
              )}

              {canCustomerAct(sample) && (
                <div className="design-action-box" id={!adminView ? 'request-confirm-actions' : undefined}>
                  {combinedQuotation?.design_sample_id && Number(combinedQuotation.design_sample_id) === Number(sample.id) ? <>
                    <p>Hãy xem cả mẫu và giá rồi chọn xác nhận hoặc yêu cầu chỉnh sửa.</p>
                    <button className="btn btn-primary-custom" type="button" disabled={isSubmitting || combinedQuotation.status !== 'sent'} onClick={confirmCombinedOffer}>
                      {isSubmitting ? 'Đang xác nhận...' : 'Xác nhận mẫu thiết kế và báo giá'}
                    </button>
                    <button className="btn btn-outline-custom" type="button" disabled={isSubmitting || combinedQuotation.status !== 'sent'} onClick={() => setActiveRevisionSampleId(sample.id)}>
                      Yêu cầu chỉnh sửa
                    </button>
                  </> : <>
                    <button className="btn btn-primary-custom" type="button" onClick={() => approveSample(sample.id)}>
                      Duyệt mẫu
                    </button>
                    <button className="btn btn-outline-custom" type="button" onClick={() => setActiveRevisionSampleId(sample.id)}>
                      Yêu cầu chỉnh sửa
                    </button>
                  </>}

                  {Number(activeRevisionSampleId) === Number(sample.id) && (
                    <div className="revision-form">
                      <textarea
                        className="form-control"
                        rows="3"
                        value={revisionContent}
                        onChange={(event) => setRevisionContent(event.target.value)}
                        placeholder="Nội dung cần chỉnh sửa..."
                      ></textarea>
                      <button className="btn btn-primary-custom" type="button" disabled={isSubmitting} onClick={() => combinedQuotation?.design_sample_id && Number(combinedQuotation.design_sample_id) === Number(sample.id) ? sendCombinedRevision(sample.id) : sendRevision(sample.id)}>
                        Gửi yêu cầu chỉnh sửa
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

export default DesignSamples
