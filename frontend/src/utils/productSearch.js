export function normalizeProductSearch(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
}

export function tokenizeProductSearch(value) {
  return [...new Set(normalizeProductSearch(value)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1))]
}

export function getProductSearchKey(value) {
  return tokenizeProductSearch(value).sort().join(' ')
}

const FIELD_WEIGHTS = Object.freeze({
  name: { exact: 100, prefix: 70 },
  category: { exact: 60, prefix: 45 },
  description: { exact: 25, prefix: 15 },
})

const getTokenFieldScore = (fieldName, value, term) => {
  const tokens = tokenizeProductSearch(value)
  const weights = FIELD_WEIGHTS[fieldName]
  if (tokens.includes(term)) return weights.exact
  if (tokens.some((token) => token.startsWith(term))) return weights.prefix
  return 0
}

export function getProductSearchScore(product, query) {
  const terms = tokenizeProductSearch(query)
  if (!terms.length) return 0

  const fields = {
    name: product?.name,
    category: product?.category_name,
    description: product?.description,
  }
  let score = 0
  for (const term of terms) {
    const bestFieldScore = Math.max(...Object.entries(fields).map(([field, value]) => getTokenFieldScore(field, value, term)))
    if (bestFieldScore <= 0) return 0
    score += bestFieldScore
  }

  return score
}

export function buildProductSearchUrl(value) {
  const keyword = String(value ?? '').trim().replace(/\s+/g, ' ')
  return keyword ? `/products?search=${encodeURIComponent(keyword)}` : '/products'
}
