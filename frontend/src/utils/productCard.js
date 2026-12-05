import { recordRecommendationInteraction } from './recommendationContext'

export const getProductBadge = (product) => {
  if (Number(product?.stock_quantity || 0) < 1) return 'Hết hàng'
  if (product?.is_best_seller) return 'Bán chạy'
  if (product?.is_new) return 'Mới'
  return ''
}

export const getProductRatingText = (product) => {
  const average = Number(product?.average_rating || 0)
  const count = Number(product?.review_count || 0)

  if (count < 1) return 'Chưa có đánh giá'
  return `${average.toFixed(1)} (${count})`
}

export const toggleProductFavorite = async ({ product, api, navigate, onSuccess, onMessage, onError }) => {
  if (!localStorage.getItem('token')) {
    if (onError) onError('Vui lòng đăng nhập để thêm sản phẩm yêu thích.')
    navigate('/login')
    return
  }

  try {
    const response = product.is_favorited
      ? await api.delete(`/products/${product.id}/favorite`)
      : await api.post(`/products/${product.id}/favorite`)

    const nextFavorite = response.data.data
    if (onSuccess) onSuccess(nextFavorite)
    if (nextFavorite?.is_favorited) recordRecommendationInteraction('favorite', product.id, { notify: false })
    window.dispatchEvent(new Event('favoriteChanged'))
    if (onMessage) onMessage(response.data.message || 'Đã cập nhật yêu thích.')
  } catch (requestError) {
    if (onError) onError(requestError.response?.data?.message || 'Không thể cập nhật yêu thích.')
  }
}

export const applyFavoriteChange = (items, favorite) => {
  return items.map((item) => (
    Number(item.id) === Number(favorite.product_id)
      ? {
          ...item,
          is_favorited: favorite.is_favorited,
          favorite_count: Number(favorite.favorite_count || 0),
        }
      : item
  ))
}
