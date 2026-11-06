// Uses the existing Axios/JWT client. Persist only an idempotency key and digest,
// never images, descriptions, JWTs or customer contact data in sessionStorage.
export async function submitHandmade({ api, form, images, aiPreviewId, aiOptionIndex, aiSelectionRequired = false }) {
  const hasAiSelectionData = Boolean(aiPreviewId) || aiOptionIndex !== undefined && aiOptionIndex !== null
  const shouldAttachAiSelection = aiSelectionRequired || hasAiSelectionData
  if (shouldAttachAiSelection && (!aiPreviewId || !Number.isInteger(aiOptionIndex) || aiOptionIndex < 0 || aiOptionIndex > 2)) {
    throw Error('Mẫu AI đã chọn thiếu thông tin cần thiết. Vui lòng chọn lại mẫu trước khi gửi yêu cầu.')
  }
  const payload = new FormData()
  Object.entries(form).forEach(([key, value]) => payload.append(key, value))
  images.forEach(image => payload.append('images', image))
  if (shouldAttachAiSelection) {
    payload.append('ai_preview_id', aiPreviewId)
    payload.append('ai_option_index', String(aiOptionIndex))
  }
  return (await api.post('/custom-requests', payload)).data.request
}
