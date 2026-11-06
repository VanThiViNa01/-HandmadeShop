export function buildProductSearchUrl(value) {
  const keyword = String(value ?? '').trim()
  return keyword ? `/products?search=${encodeURIComponent(keyword)}` : '/products'
}
