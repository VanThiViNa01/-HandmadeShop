const INTERACTION_TYPES = new Set(['view', 'favorite', 'cart'])
const MAX_INTERACTIONS = 30
const MAX_SEARCHES = 20

const normalizeSearch = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/Đ/g, 'D')
  .toLowerCase()
  .trim()
  .replace(/\s+/g, ' ')

const getScope = () => {
  try {
    const user = JSON.parse(localStorage.getItem('user') || 'null')
    const id = Number(user?.id)
    if (Number.isSafeInteger(id) && id > 0) return `user-${id}`
  } catch {
    // Keep the local recommendation context isolated to the guest scope.
  }
  return 'guest'
}

const getStorageKey = (kind) => `len-nha-minh:recommendations:${getScope()}:${kind}`

const readList = (key) => {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

const notifyChanged = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('recommendationsChanged'))
}

export const recordRecommendationInteraction = (behaviorType, productId, { notify = true } = {}) => {
  const id = Number(productId)
  if (!INTERACTION_TYPES.has(behaviorType) || !Number.isSafeInteger(id) || id < 1) return
  try {
    const key = getStorageKey('interactions')
    const existing = readList(key)
      .filter((entry) => Number(entry.product_id) !== id || entry.behavior_type !== behaviorType)
    existing.unshift({ product_id: id, behavior_type: behaviorType, event_at: new Date().toISOString() })
    localStorage.setItem(key, JSON.stringify(existing.slice(0, MAX_INTERACTIONS)))
    if (notify) notifyChanged()
  } catch {
    // Recommendations still use the database-backed signals if local storage is unavailable.
  }
}

export const recordRecommendationSearch = (query) => {
  const text = String(query || '').trim().replace(/\s+/g, ' ').slice(0, 100)
  const normalized = normalizeSearch(text)
  if (normalized.length < 2) return
  try {
    const key = getStorageKey('searches')
    const previous = readList(key).find((entry) => normalizeSearch(entry.query) === normalized)
    const existing = readList(key).filter((entry) => normalizeSearch(entry.query) !== normalized)
    existing.unshift({ query: text, search_count: Math.min(5, Math.max(1, Number(previous?.search_count) || 1) + (previous ? 1 : 0)), event_at: new Date().toISOString() })
    localStorage.setItem(key, JSON.stringify(existing.slice(0, MAX_SEARCHES)))
    notifyChanged()
  } catch {
    // Search navigation remains available if local storage is unavailable.
  }
}

export const getRecommendationContext = () => ({
  interactions: readList(getStorageKey('interactions'))
    .filter((entry) => INTERACTION_TYPES.has(entry.behavior_type) && Number.isSafeInteger(Number(entry.product_id)))
    .slice(0, MAX_INTERACTIONS),
  searches: readList(getStorageKey('searches'))
    .filter((entry) => normalizeSearch(entry.query).length >= 2)
    .slice(0, MAX_SEARCHES),
})

