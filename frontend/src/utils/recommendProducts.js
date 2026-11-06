const normalizeText = (value) => String(value || '').trim().toLowerCase()

const getItemProductId = (item) => Number(item?.product_id || item?.id || 0)

const uniqueById = (items) => {
  const seen = new Set()

  return items.filter((item) => {
    const id = Number(item?.id || 0)
    if (!id || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

export const getCategoryAwareRecommendations = ({
  products = [],
  referenceItems = [],
  excludeProductIds = [],
  limit = 5,
}) => {
  const productMap = new Map(
    products.map((product) => [Number(product.id), product]),
  )
  const excludedIds = new Set(excludeProductIds.map(Number).filter(Boolean))
  const categoryIds = new Set()
  const categoryNames = new Set()

  referenceItems.forEach((item) => {
    const itemProductId = getItemProductId(item)
    const matchedProduct = productMap.get(itemProductId)

    if (itemProductId) excludedIds.add(itemProductId)

    const categoryId = item?.category_id || matchedProduct?.category_id
    const categoryName = item?.category_name || matchedProduct?.category_name

    if (categoryId) categoryIds.add(Number(categoryId))
    if (categoryName) categoryNames.add(normalizeText(categoryName))
  })

  const candidates = uniqueById(products).filter((product) => !excludedIds.has(Number(product.id)))

  const sameCategory = candidates.filter((product) => {
    const productCategoryId = Number(product.category_id || 0)
    const productCategoryName = normalizeText(product.category_name)

    return (productCategoryId && categoryIds.has(productCategoryId))
      || (productCategoryName && categoryNames.has(productCategoryName))
  })

  const sameCategoryIds = new Set(sameCategory.map((product) => Number(product.id)))
  const fallbackProducts = candidates.filter((product) => !sameCategoryIds.has(Number(product.id)))

  return [...sameCategory, ...fallbackProducts].slice(0, limit)
}
