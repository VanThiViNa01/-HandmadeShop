export const createBuyNowIntent = (productId, quantity = 1) => ({
  product_id: Number(productId),
  quantity: Number(quantity),
  idempotency_key: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`,
  created_at: Date.now(),
})

export const startBuyNow = (productId, quantity, navigate) => {
  const buyNowIntent = createBuyNowIntent(productId, quantity)
  sessionStorage.setItem('buyNowIntent', JSON.stringify(buyNowIntent))
  navigate(localStorage.getItem('token') ? '/checkout' : '/login', { state: { buyNowIntent } })
  return buyNowIntent
}
