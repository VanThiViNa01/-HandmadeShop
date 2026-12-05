import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { transformWithOxc } from 'vite'

const require = createRequire(import.meta.url)
const React = require('react')
let componentVersion = 0

function createHarness(productOverrides = {}, reviewOverrides = {}) {
  const hooks = { states: [], effects: [], stateCursor: 0, effectCursor: 0 }
  const calls = []
  const navigations = []
  const relatedProducts = [
    { id: 41, name: 'Hoa len nhỏ', image_url: '/uploads/products/related.jpg', price: 25000, stock_quantity: 3, average_rating: 0, review_count: 0 },
  ]
  const product = {
    id: 40,
    name: 'Túi len hoa nhỏ',
    category_id: 2,
    category_name: 'Túi xách',
    description: 'Mô tả có thật từ API.',
    price: 20000,
    stock_quantity: 4,
    image_url: '/uploads/products/main.jpg',
    images: [
      { image_url: '/uploads/products/main.jpg' },
      { image_url: '/uploads/products/side.jpg' },
    ],
    is_favorited: false,
    ...productOverrides,
  }
  const reviews = {
    average_rating: 4.5,
    review_count: 2,
    reviews: [{ id: 7, rating: 5, comment: 'Đẹp và chắc tay.', customer_name: 'Khách thử', created_at: '2026-10-01T00:00:00Z' }],
    ...reviewOverrides,
  }
  const api = {
    async get(path) {
      if (path === '/products/40') return { data: { data: product } }
      if (path === '/products') return { data: { data: [product, ...relatedProducts] } }
      if (path === '/products/40/reviews') return { data: { data: reviews } }
      throw new Error(`Unexpected GET ${path}`)
    },
    async post(path, payload) {
      calls.push({ method: 'post', path, payload })
      if (path === '/cart/items') return { data: { message: 'Đã thêm vào giỏ.' } }
      if (path === '/products/40/favorite') return { data: { data: { product_id: 40, is_favorited: true, favorite_count: 1 }, message: 'Đã yêu thích.' } }
      throw new Error(`Unexpected POST ${path}`)
    },
    async delete(path) {
      calls.push({ method: 'delete', path })
      return { data: { data: { product_id: 40, is_favorited: false, favorite_count: 0 } } }
    },
  }

  globalThis.__pdHooks = {
    useState(initial) {
      const index = hooks.stateCursor++
      if (!(index in hooks.states)) hooks.states[index] = initial
      return [hooks.states[index], (next) => { hooks.states[index] = typeof next === 'function' ? next(hooks.states[index]) : next }]
    },
    useMemo(factory) { return factory() },
    useEffect(effect, deps) {
      const index = hooks.effectCursor++
      const previous = hooks.effects[index]
      const changed = !previous || !deps || deps.some((value, i) => value !== previous.deps?.[i])
      if (changed) {
        previous?.cleanup?.()
        hooks.effects[index] = { deps, cleanup: effect() }
      }
    },
  }
  globalThis.__pdRouter = {
    Link: 'a',
    useNavigate: () => (path, options) => navigations.push({ path, options }),
    useParams: () => ({ id: '40' }),
  }
  globalThis.__pdApi = api
  globalThis.__pdStartBuyNow = (productId, quantity, navigate) => {
    const buyNowIntent = {
      product_id: Number(productId),
      quantity: Number(quantity),
      idempotency_key: globalThis.window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`,
      created_at: Date.now(),
    }
    globalThis.sessionStorage.setItem('buyNowIntent', JSON.stringify(buyNowIntent))
    navigate(globalThis.localStorage?.getItem('token') ? '/checkout' : '/login', { state: { buyNowIntent } })
    return buyNowIntent
  }
  globalThis.__pdGetImageSrc = (value) => `resolved:${value}`
  globalThis.__pdRecommendations = ({ products, excludeProductIds, limit }) => products.filter((item) => !excludeProductIds.includes(item.id)).slice(0, limit)
  globalThis.__pdFavoriteHelpers = {
    applyFavoriteChange(items, favorite) {
      return items.map((item) => item.id === favorite.product_id ? { ...item, ...favorite } : item)
    },
    getProductBadge(item) { return item.stock_quantity < 1 ? 'Hết hàng' : '' },
    getProductRatingText(item) { return Number(item.review_count) > 0 ? `${Number(item.average_rating).toFixed(1)} (${item.review_count})` : 'Chưa có đánh giá' },
    async toggleProductFavorite({ product: item, api: client, navigate, onSuccess, onMessage }) {
      if (!globalThis.localStorage?.getItem('token')) { navigate('/login'); return }
      const response = item.is_favorited ? await client.delete(`/products/${item.id}/favorite`) : await client.post(`/products/${item.id}/favorite`)
      onSuccess(response.data.data)
      onMessage?.(response.data.message)
    },
  }
  globalThis.__pdRecommendationContext = { recordRecommendationInteraction() {} }

  return { hooks, calls, navigations, api }
}

function find(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of React.Children.toArray(node.props?.children)) {
    const match = find(child, predicate)
    if (match) return match
  }
  return null
}

async function loadComponent() {
  let source = await fs.readFile(new URL('../src/pages/ProductDetail.jsx', import.meta.url), 'utf8')
  source = source
    .replace("import { useEffect, useState } from 'react'", 'const {useEffect,useState}=globalThis.__pdHooks')
    .replace("import { Link, useNavigate, useParams } from 'react-router-dom'", 'const {Link,useNavigate,useParams}=globalThis.__pdRouter')
    .replace("import api from '../services/api'", 'const api=globalThis.__pdApi')
    .replace("import { getImageSrc } from '../utils/imageUrl'", 'const getImageSrc=globalThis.__pdGetImageSrc')
    .replace("import { startBuyNow } from '../utils/buyNow'", 'const startBuyNow=globalThis.__pdStartBuyNow')
    .replace("import { getCategoryAwareRecommendations } from '../utils/recommendProducts'", 'const getCategoryAwareRecommendations=globalThis.__pdRecommendations')
    .replace("import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'", 'const {applyFavoriteChange,getProductBadge,getProductRatingText,toggleProductFavorite}=globalThis.__pdFavoriteHelpers')
    .replace("import { recordRecommendationInteraction } from '../utils/recommendationContext'", 'const {recordRecommendationInteraction}=globalThis.__pdRecommendationContext')
    .replace("import './ProductDetail.css'", '')
  const transformed = await transformWithOxc(source, 'ProductDetail.jsx', { jsx: { runtime: 'classic' } })
  const reactUrl = pathToFileURL(require.resolve('react')).href
  return (await import(`data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(reactUrl)};\n${transformed.code}`).toString('base64')}#${++componentVersion}`)).default
}

function render(Component, harness) {
  harness.hooks.stateCursor = 0
  harness.hooks.effectCursor = 0
  return Component()
}

function clearGlobals() {
  for (const key of ['__pdHooks', '__pdRouter', '__pdApi', '__pdGetImageSrc', '__pdStartBuyNow', '__pdRecommendations', '__pdFavoriteHelpers', '__pdRecommendationContext']) delete globalThis[key]
}

test('product detail uses real gallery data and preserves purchase, favorite, review and custom-request actions', async () => {
  const oldStorage = globalThis.localStorage
  const oldWindow = globalThis.window
  const oldSessionStorage = globalThis.sessionStorage
  globalThis.localStorage = { getItem: (key) => key === 'token' ? 'TEST_TOKEN' : null }
  const session = new Map()
  globalThis.sessionStorage = { setItem: (key, value) => session.set(key, value), getItem: (key) => session.get(key), removeItem: (key) => session.delete(key) }
  let cartChanges = 0
  globalThis.window = { dispatchEvent: () => { cartChanges += 1 } }
  globalThis.Event ||= class Event { constructor(type) { this.type = type } }

  try {
    const harness = createHarness()
    const ProductDetail = await loadComponent()
    let tree = render(ProductDetail, harness)
    await new Promise((resolve) => setImmediate(resolve))
    tree = render(ProductDetail, harness)

    const thumbnails = find(tree, (node) => node.type === 'button' && /^Xem ảnh \d+$/.test(node.props['aria-label'] || ''))
    assert.equal(thumbnails, null, 'the detail page has no thumbnails or image carousel')
    const mainImage = find(tree, (node) => node.type === 'img' && node.props.alt === 'Túi len hoa nhỏ')
    assert.equal(mainImage.props.src, 'resolved:/uploads/products/main.jpg', 'the API primary image is preferred')
    mainImage.props.onError()
    tree = render(ProductDetail, harness)
    assert(find(tree, (node) => node.type === 'div' && node.props.className === 'pd-image-placeholder'), 'a failed image shows a fallback state')

    const quantityInput = find(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'Số lượng')
    quantityInput.props.onChange({ target: { value: '2' } })
    tree = render(ProductDetail, harness)
    assert(find(tree, (node) => node.type === 'strong' && node.props.children === '40.000đ'), 'subtotal follows selected quantity')

    const addButton = find(tree, (node) => node.type === 'button' && node.props.children === 'Thêm vào giỏ hàng')
    await addButton.props.onClick()
    assert.deepEqual(harness.calls.find((call) => call.path === '/cart/items').payload, { product_id: 40, quantity: 2 })
    assert.equal(cartChanges, 1)

    tree = render(ProductDetail, harness)
    const buyNowButton = find(tree, (node) => node.type === 'button' && node.props.children === 'Mua ngay')
    await buyNowButton.props.onClick()
    assert.deepEqual(harness.navigations[0].path, '/checkout')
    assert.equal(harness.navigations[0].options.state.buyNowIntent.product_id, 40)
    assert.equal(harness.navigations[0].options.state.buyNowIntent.quantity, 2)
    assert.match(harness.navigations[0].options.state.buyNowIntent.idempotency_key, /^[A-Za-z0-9_-]{20,80}$/)
    assert.equal(harness.calls.filter((call) => call.path === '/cart/items').length, 1, 'Buy Now does not add to or change the cart')
    assert.equal(session.has('buyNowIntent'), true, 'the checkout intent survives login or a page reload')

    tree = render(ProductDetail, harness)
    const favoriteButton = find(tree, (node) => node.type === 'button' && node.props['aria-label'] === 'Thêm vào yêu thích')
    await favoriteButton.props.onClick({ preventDefault() {}, stopPropagation() {} })
    assert(harness.calls.some((call) => call.path === '/products/40/favorite'))

    tree = render(ProductDetail, harness)
    const customizeLink = find(tree, (node) => node.type === 'a' && node.props.to === '/custom-request?product_id=40')
    assert(customizeLink, 'custom request keeps product ID in the existing route')
    assert(find(tree, (node) => node.type === 'p' && node.props.children === 'Mô tả có thật từ API.'), 'description comes from the API')
    assert(!find(tree, (node) => node.type === 'p' && node.props.className === 'pd-short-description'), 'a short description is not repeated verbatim above the full description')
    assert(!find(tree, (node) => node.type === 'h2' && node.props.children === 'Từ cuộn len đến món quà nhỏ'), 'invented story block is omitted')
    assert(find(tree, (node) => node.type === 'h2' && node.props.children === 'Bạn thích mẫu này nhưng muốn thay đổi một chút?'), 'custom CTA uses the requested compact copy')
    assert(find(tree, (node) => node.type === 'strong' && node.props.children === '4.5'), 'review average comes from API data')
  } finally {
    clearGlobals()
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    if (oldSessionStorage === undefined) delete globalThis.sessionStorage
    else globalThis.sessionStorage = oldSessionStorage
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  }
})

test('Buy Now redirects unauthenticated customers to login with the selected product and quantity', async () => {
  const oldStorage = globalThis.localStorage
  const oldWindow = globalThis.window
  const oldSessionStorage = globalThis.sessionStorage
  globalThis.localStorage = { getItem: () => null }
  globalThis.sessionStorage = { setItem() {} }
  globalThis.window = {}
  try {
    const harness = createHarness()
    const ProductDetail = await loadComponent()
    let tree = render(ProductDetail, harness)
    await new Promise((resolve) => setImmediate(resolve))
    tree = render(ProductDetail, harness)
    const buyNow = find(tree, (node) => node.type === 'button' && node.props.children === 'Mua ngay')
    await buyNow.props.onClick()
    assert.equal(harness.navigations[0].path, '/login')
    assert.equal(harness.navigations[0].options.state.buyNowIntent.product_id, 40)
    assert.equal(harness.navigations[0].options.state.buyNowIntent.quantity, 1)
    assert.equal(harness.calls.some((call) => call.path === '/cart/items'), false)
  } finally {
    clearGlobals()
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    if (oldSessionStorage === undefined) delete globalThis.sessionStorage
    else globalThis.sessionStorage = oldSessionStorage
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  }
})

test('missing optional product details and reviews render without fabricated content', async () => {
  const harness = createHarness({ description: '', images: [], image_url: '' }, { average_rating: 0, review_count: 0, reviews: [] })
  const ProductDetail = await loadComponent()
  let tree = render(ProductDetail, harness)
  await new Promise((resolve) => setImmediate(resolve))
  tree = render(ProductDetail, harness)

  assert(find(tree, (node) => node.type === 'div' && node.props.className === 'pd-image-placeholder'))
  assert(!find(tree, (node) => node.type === 'section' && node.props.className === 'pd-content-card'), 'description card is hidden without a description')
  assert(find(tree, (node) => node.type === 'div' && node.props.className === 'pd-empty-reviews'))
  assert(!find(tree, (node) => node.type === 'strong' && node.props.children === '0.0'), 'empty review score is not presented as a rating')
  clearGlobals()
})

test('product detail stylesheet provides compact tablet and mobile layouts', async () => {
  const css = await fs.readFile(new URL('../src/pages/ProductDetail.css', import.meta.url), 'utf8')
  assert.match(css, /@media \(max-width: 980px\)/)
  assert.match(css, /@media \(max-width: 860px\)/)
  assert.match(css, /height: clamp\(260px,76vw,340px\)/)
  assert.match(css, /@media \(max-width: 380px\)/)
  assert.match(css, /grid-template-columns: minmax\(0,1fr\)/)
})
