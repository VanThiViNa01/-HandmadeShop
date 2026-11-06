const productTypes = new Set(['Thú len', 'Móc khóa len', 'Hoa len', 'Túi len', 'Đồ trang trí len', 'Phụ kiện len'])
const fieldNames = ['product_type', 'title', 'description', 'color', 'size', 'quantity', 'expected_budget', 'desired_date']

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function normalizeIdeaSuggestions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join('|') !== [...fieldNames].sort().join('|')) {
    throw new Error('AI trả về dữ liệu không đúng định dạng. Bạn vẫn có thể điền form thủ công.')
  }
  if (value.product_type !== null && !productTypes.has(value.product_type)) throw new Error('AI trả về loại sản phẩm không hợp lệ.')
  for (const field of ['title', 'description', 'color', 'size']) {
    if (value[field] !== null && typeof value[field] !== 'string') throw new Error('AI trả về dữ liệu không đúng định dạng.')
  }
  if (value.quantity !== null && (!Number.isSafeInteger(value.quantity) || value.quantity < 1 || value.quantity > 10000)) throw new Error('AI trả về số lượng không hợp lệ.')
  if (value.expected_budget !== null && (!Number.isSafeInteger(value.expected_budget) || value.expected_budget < 0 || value.expected_budget > 10000000000)) throw new Error('AI trả về ngân sách không hợp lệ.')
  if (value.desired_date !== null && !isIsoDate(value.desired_date)) throw new Error('AI trả về ngày không hợp lệ.')
  return Object.fromEntries(fieldNames.map(field => [field, value[field]]))
}

export async function requestHandmadeIdeaAnalysis(api, idea) {
  const response = await api.post('/custom-requests/ai/analyze-idea', { idea })
  if (response.data?.success !== true) throw new Error('Không thể phân tích ý tưởng. Bạn vẫn có thể điền form thủ công.')
  return normalizeIdeaSuggestions(response.data.data)
}

export function mergeIdeaSuggestions(current, suggestions, touchedFields = new Set(), baseline = current) {
  const next = { ...current }
  for (const field of fieldNames) {
    if (touchedFields.has(field) || current[field] !== baseline[field]) continue
    const value = suggestions?.[field]
    if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) continue
    next[field] = ['quantity', 'expected_budget'].includes(field) ? String(value) : value
  }
  return next
}
