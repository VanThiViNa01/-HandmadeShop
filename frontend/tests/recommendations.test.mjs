import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

const read = (path) => fs.readFile(new URL(path, import.meta.url), 'utf8')

test('homepage shows five accumulated recommendations in the shared product grid and card style', async () => {
  const source = await read('../src/pages/Home.jsx')
  const styles = await read('../src/pages/HomeRecommendations.css')
  assert.match(source, /api\.get\('\/recommendations\/for-you',\s*\{\s*params:\s*\{\s*context:/)
  assert.match(source, /source === 'personalized' \? 'personalized' : 'popular'/)
  assert.match(source, /response\.data\?\.interest_categories/)
  assert.match(source, /recommendationMode === 'personalized' \? 'Gợi ý dành riêng cho bạn' : 'Có thể bạn sẽ thích'/)
  assert.match(source, /product\.reason \|\| 'Sản phẩm được cửa hàng giới thiệu'/)
  assert.match(source, /recommendationProducts\.slice\(0, 5\)\.map\(/)
  assert.match(source, /home-product-grid home-recommendations__grid/)
  assert.match(source, /home-product-card home-product-card-new/)
  assert.doesNotMatch(source, /home-recommendations__eyebrow|home-recommendations__card/)
  assert.match(source, /Những món len phù hợp với sở thích của bạn\./)
  assert.match(styles, /white-space:\s*nowrap/)
  assert.match(styles, /font-weight:\s*400/)
  assert.match(styles, /@media \(max-width: 1199px\)/)
  assert.match(styles, /@media \(max-width: 575px\)/)
  assert.match(styles, /home-recommendations/)
  assert.match(styles, /grid-template-columns:\s*repeat\(5,/)
  assert.match(styles, /grid-template-columns:\s*repeat\(3,/)
  assert.match(styles, /grid-template-columns:\s*repeat\(2,/)
  assert.match(source, /data\.slice\(0, 5\)/)
  assert.match(source, /api\.get\('\/products'\)/)
  assert.match(source, /api\.get\('\/categories'\)/)
})

test('homepage featured products are ranked by completed sales, not favorites', async () => {
  const source = await read('../src/pages/Home.jsx')
  assert.match(source, /Number\(second\.total_sold \|\| 0\) - Number\(first\.total_sold \|\| 0\)/)
  assert.match(source, /\.slice\(0, 10\)\)/)
  const salesSection = source.match(/<section className="home-products">([\s\S]*?)<\/section>/)?.[1] || ''
  assert.match(salesSection, /bestSellingProducts\.map\(/)
  assert.doesNotMatch(salesSection, /favorite_count/)
  assert.match(source, /featuredProducts\.slice\(0, 5\)/)
  assert.match(source, /Top 10 sản phẩm theo lượt bán/)
})

test('product detail keeps recommendation API errors optional to the main product page', async () => {
  const source = await read('../src/pages/ProductDetail.jsx')
  const styles = await read('../src/pages/ProductDetail.css')
  assert.match(source, /api\.get\(`\/recommendations\/similar\/\$\{productData\.id\}`\)/)
  assert.match(source, /catch\(\(\) => \{ if \(isCurrent\) \{ setRelatedProducts\(\[\]\); setRelatedError\(true\) \} \}\)/)
  assert.match(source, /relatedProducts\.slice\(0, 5\)\.map\(/)
  assert.match(styles, /\.pd-related-grid\s*\{[^}]*grid-template-columns:\s*repeat\(5,/)
  assert.match(source, /Sản phẩm tương tự/)
})

test('order detail shows up to five recommendations with homepage product-card styling', async () => {
  const source = await read('../src/pages/OrderDetail.jsx')
  const styles = await read('../src/pages/OrderDetail.css')
  assert.match(source, /recommendedProducts\.slice\(0, 5\)\.map\(/)
  assert.match(source, /home-product-card-new/)
  assert.match(source, /home-product-info-new/)
  assert.match(styles, /order-detail-recommend-grid\s*\{[^}]*repeat\(5,/)
  assert.match(styles, /order-detail-recommend-grid\s*\{[^}]*repeat\(2,/s)
})

test('cart recommendations show up to five products using homepage product-card styling', async () => {
  const source = await read('../src/pages/Cart.jsx')
  const styles = await read('../src/pages/CartRecommendations.css')
  assert.match(source, /recommendedProducts\.slice\(0, 5\)\.map\(/)
  assert.match(source, /home-product-card-new/)
  assert.match(source, /home-product-info-new/)
  assert.match(styles, /cart-recommend-home-grid\s*\{[^}]*repeat\(5,/)
  assert.match(styles, /cart-recommend-home-grid\s*\{[^}]*repeat\(2,/s)
})

test('custom request suggestions use existing form values and only link to products', async () => {
  const source = await read('../src/pages/CustomRequest.jsx')
  assert.match(source, /api\.get\('\/recommendations\/by-need'/)
  assert.match(source, /formData\.product_type, formData\.title, formData\.description, formData\.color, formData\.size/)
  assert.match(source, /to=\{`\/products\/\$\{product\.id\}`\}/)
  assert.match(source, /Bạn vẫn có thể gửi yêu cầu handmade riêng/)
})

test('recommendations leave cart, checkout, and handmade submit contracts intact', async () => {
  const cart = await read('../src/pages/Cart.jsx')
  const checkout = await read('../src/pages/Checkout.jsx')
  const submit = await read('../src/services/handmadeSubmit.js')
  assert.match(cart, /api\.get\('\/cart'\)/)
  assert.match(checkout, /api\.post\('\/orders'/)
  assert.match(submit, /custom-requests/)
})
