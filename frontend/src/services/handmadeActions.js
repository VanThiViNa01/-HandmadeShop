export function actionRequest(action, detail, values = {}, adminView = false) {
  const id = String(detail?.requestId || '')
  if (!/^[1-9]\d*$/.test(id) || detail?.progress?.requiresReview !== false || !Number.isSafeInteger(detail.revision)) throw Error('Chưa có dữ liệu V2 đã xác minh.')
  const base = '/custom-requests/v2/', revision = { expectedRevision: detail.revision }
  const roles = adminView ? ['publish', 'approve', 'quote'] : ['select', 'adjust', 'accept', 'reject', 'order']
  if (!roles.includes(action)) throw Error('Thao tác không phù hợp vai trò.')
  const phases = { publish: ['awaiting_samples'], select: ['choosing_sample','shop_review','sample_rejected','shop_revision_requested'], adjust: ['choosing_sample','shop_review','sample_rejected','shop_revision_requested'], approve: ['shop_review'], quote: ['shop_approved'], accept: ['quote_sent'], reject: ['quote_sent'], order: ['quote_accepted'] }
  if (!phases[action]?.includes(detail.phase)) throw Error('Trạng thái đã thay đổi. Hãy đọc lại trước khi thao tác.')
  if (action === 'publish') return { path: base + 'admin/' + id + '/demo-batches', payload: revision }
  if (action === 'order') return { path: base + id + '/orders', payload: revision }
  if (action === 'adjust') return { path: base + id + '/adjustments', payload: { ...revision, reason: values.reason } }
  if (action === 'select') {
    if (!detail.options?.some(o => o.id === values.optionId)) throw Error('Mẫu không thuộc lượt hiện hành.')
    return { path: base + id + '/options/' + values.optionId + '/select', payload: { ...revision, batchId: detail.batch.id } }
  }
  if (action === 'approve') return { path: base + 'admin/' + id + '/options/' + detail.selectedOptionId + '/approve', payload: { ...revision, batchId: detail.batch.id, selectionId: detail.selectionId } }
  if (action === 'quote') {
    if (!detail.shopConfirmed || !detail.confirmedSample?.decisionId) throw Error('Chưa có xác nhận shop hợp lệ.')
    return { path: base + 'admin/' + id + '/quotations', payload: { ...values, quantity: Number(values.quantity), completionDays: Number(values.completionDays), expiresAt: values.expiresAt ? new Date(values.expiresAt).toISOString() : null, ...revision, batchId: detail.batch.id, optionId: detail.selectedOptionId, selectionId: detail.selectionId, approvalId: detail.confirmedSample.decisionId } }
  }
  if (!detail.quotation || (action === 'accept' && !detail.quotation.canAccept)) throw Error('Báo giá không còn có thể xác nhận.')
  return { path: base + id + '/quotations/' + detail.quotation.id + '/' + action, payload: { ...revision, quoteVersion: detail.quotation.version, ...(action === 'reject' ? { reason: values.reason } : {}) } }
}

export function createActionClient({ api, storage, actorId, requestId, randomUUID = () => crypto.randomUUID() }) {
  if (!/^[1-9]\d*$/.test(String(actorId)) || !/^[1-9]\d*$/.test(String(requestId))) throw Error('Phiên đăng nhập hoặc mã yêu cầu không hợp lệ.')
  const slot = `lnm.handmade.actions.${actorId}.${requestId}`
  const valid = op => op && String(op.actorId) === String(actorId) && String(op.requestId) === String(requestId)
    && /^[A-Za-z0-9:_-]{16,100}$/.test(op.key) && typeof op.path === 'string'
    && new RegExp(`^/custom-requests/v2/(admin/)?${requestId}/(orders|demo-batches|adjustments|options/[1-9]\\d*/(select|approve)|quotations(/[1-9]\\d*/(accept|reject))?)$`).test(op.path)
  let pending = null, locked = false
  try { pending = JSON.parse(storage.getItem(slot) || 'null') } catch { throw Error('Không đọc được lần gửi trước.') }
  if (pending && !valid(pending)) throw Error('Mã thao tác trước không hợp lệ; không tự gửi lại.')
  async function send(op) {
    if (locked) throw Error('Đang xử lý thao tác trước.')
    if (!valid(op)) throw Error('Thao tác không hợp lệ.')
    locked = true
    try {
      const r = await api.post(op.path, op.payload, { headers: { 'Idempotency-Key': op.key } })
      if (r.data?.success !== true) throw Error('Chưa xác minh được kết quả.')
      storage.removeItem(slot); pending = null; return r.data.data
    } catch (e) {
      if ([400,403,404].includes(e.response?.status) || (e.response?.status === 409 && e.response.data?.code !== 'IDEMPOTENCY_CONFLICT')) { storage.removeItem(slot); pending = null }
      throw e
    } finally { locked = false }
  }
  return { getPending: () => pending, async run(operation) {
    if (pending || locked) throw Error('Còn thao tác chưa rõ kết quả. Chỉ thử lại đúng yêu cầu cũ.')
    const op = { ...operation, actorId, requestId, key: randomUUID() }
    if (!valid(op)) throw Error('Thao tác không hợp lệ.')
    storage.setItem(slot, JSON.stringify(op)); pending = op; return send(op)
  }, retry() { if (!pending) throw Error('Không có thao tác cần thử lại.'); return send(pending) } }
}
