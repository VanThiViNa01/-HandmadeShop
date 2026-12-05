import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { transformWithOxc } from 'vite'

const require = createRequire(import.meta.url)
const React = require('react')
let version = 0

function createHarness({ products = null, fail = false } = {}) {
  const hooks = { states: [], effects: [], stateCursor: 0, effectCursor: 0 }
  const calls = []
  const items = products || [{ id: 12, name: 'Bó hoa len pastel', image_url: '/uploads/flowers.jpg', price: 180000, stock_quantity: 4, is_favorited: true, average_rating: 4.7, review_count: 8 }]
  const api = {
    async get(path) {
      calls.push({ method: 'get', path })
      if (path !== '/products/favorites') throw new Error(`Unexpected GET ${path}`)
      if (fail) throw new Error('offline')
      return { data: { data: items } }
    },
    async post(path, payload) { calls.push({ method: 'post', path, payload }); return { data: { message: 'Đã thêm vào giỏ hàng.' } } },
    async delete(path) { calls.push({ method: 'delete', path }); return { data: { message: 'Đã bỏ yêu thích.', data: { product_id: 12, is_favorited: false, favorite_count: 0 } } } },
  }
  const navigate = (path) => calls.push({ method: 'navigate', path })
  globalThis.__fvHooks = {
    useState(initial) {
      const index = hooks.stateCursor++
      if (!(index in hooks.states)) hooks.states[index] = initial
      return [hooks.states[index], (next) => { hooks.states[index] = typeof next === 'function' ? next(hooks.states[index]) : next }]
    },
    useEffect(effect, deps) {
      const index = hooks.effectCursor++
      const previous = hooks.effects[index]
      const changed = !previous || !deps || deps.some((value, i) => value !== previous.deps?.[i])
      if (changed) { previous?.cleanup?.(); hooks.effects[index] = { deps, cleanup: effect() } }
    },
  }
  globalThis.__fvRouter = { Link: 'a', useNavigate: () => navigate }
  globalThis.__fvConfirmDialog = 'dialog'
  globalThis.__fvApi = api
  globalThis.__fvImage = (path) => `resolved:${path}`
  globalThis.__fvProductHelpers = {
    getProductBadge: (product) => Number(product.stock_quantity) < 1 ? 'Hết hàng' : '',
    getProductRatingText: (product) => Number(product.review_count) > 0 ? `${Number(product.average_rating).toFixed(1)} (${product.review_count})` : 'Chưa có đánh giá',
    async toggleProductFavorite({ product, api: client, onSuccess, onMessage }) {
      const response = product.is_favorited ? await client.delete(`/products/${product.id}/favorite`) : await client.post(`/products/${product.id}/favorite`)
      onSuccess(response.data.data)
      onMessage(response.data.message)
    },
  }
  globalThis.__fvRecommendation = { recordRecommendationInteraction() {} }
  globalThis.localStorage = { getItem: (key) => key === 'token' ? 'mock-jwt' : null }
  globalThis.window = { dispatchEvent() {} }
  globalThis.Event ||= class Event { constructor(type) { this.type = type } }
  return { hooks, calls }
}

function findAll(node, predicate, matches = []) {
  if (!node || typeof node !== 'object') return matches
  if (predicate(node)) matches.push(node)
  for (const child of React.Children.toArray(node.props?.children)) findAll(child, predicate, matches)
  return matches
}

async function loadComponent() {
  let source = await fs.readFile(new URL('../src/pages/Favorites.jsx', import.meta.url), 'utf8')
  source = source
    .replace("import { useEffect, useState } from 'react'", 'const {useEffect,useState}=globalThis.__fvHooks')
    .replace("import { Link, useNavigate } from 'react-router-dom'", 'const {Link,useNavigate}=globalThis.__fvRouter')
    .replace("import ConfirmDialog from '../components/ConfirmDialog'", 'const ConfirmDialog=globalThis.__fvConfirmDialog')
    .replace("import api from '../services/api'", 'const api=globalThis.__fvApi')
    .replace("import { getImageSrc } from '../utils/imageUrl'", 'const getImageSrc=globalThis.__fvImage')
    .replace("import { getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'", 'const {getProductBadge,getProductRatingText,toggleProductFavorite}=globalThis.__fvProductHelpers')
    .replace("import { recordRecommendationInteraction } from '../utils/recommendationContext'", 'const {recordRecommendationInteraction}=globalThis.__fvRecommendation')
    .replace("import './Favorites.css'", '')
  const transformed = await transformWithOxc(source, 'Favorites.jsx', { jsx: { runtime: 'classic' } })
  const reactUrl = pathToFileURL(require.resolve('react')).href
  return (await import(`data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(reactUrl)};\n${transformed.code}`).toString('base64')}#${++version}`)).default
}

function render(Component, harness) {
  harness.hooks.stateCursor = 0
  harness.hooks.effectCursor = 0
  return Component()
}

function cleanGlobals() { for (const key of ['__fvHooks', '__fvRouter', '__fvConfirmDialog', '__fvApi', '__fvImage', '__fvProductHelpers', '__fvRecommendation', 'localStorage', 'window']) delete globalThis[key] }

test('favorites page shows API products and preserves detail, add-to-cart and confirmed removal actions', async () => {
  const harness = createHarness()
  try {
    const Page = await loadComponent()
    render(Page, harness)
    await new Promise((resolve) => setImmediate(resolve))
    let tree = render(Page, harness)
    assert(findAll(tree, (node) => node.type === 'h3' && node.props.children?.props?.children === 'Bó hoa len pastel').length)
    assert(findAll(tree, (node) => node.type === 'img' && node.props.src === 'resolved:/uploads/flowers.jpg').length)
    assert(findAll(tree, (node) => node.type === 'a' && node.props.to === '/products/12').length >= 2)

    const addButton = findAll(tree, (node) => node.type === 'button' && node.props.children === 'Thêm giỏ')[0]
    await addButton.props.onClick()
    assert(harness.calls.some((call) => call.method === 'post' && call.path === '/cart/items'))

    tree = render(Page, harness)
    const removeButton = findAll(tree, (node) => node.type === 'button' && node.props['aria-label'] === 'Bỏ Bó hoa len pastel khỏi yêu thích')[0]
    removeButton.props.onClick({ preventDefault() {}, stopPropagation() {} })
    tree = render(Page, harness)
    const dialog = findAll(tree, (node) => node.type === 'dialog' && node.props.open)[0]
    assert(dialog, 'removal remains protected by confirmation')
    await dialog.props.onConfirm()
    tree = render(Page, harness)
    assert(harness.calls.some((call) => call.method === 'delete' && call.path === '/products/12/favorite'))
    assert(findAll(tree, (node) => node.type === 'h2' && node.props.children === 'Bộ sưu tập đang trống').length)
  } finally { cleanGlobals() }
})

test('favorites page renders error and empty states without fabricated products', async () => {
  const harness = createHarness({ fail: true })
  try {
    const Page = await loadComponent()
    render(Page, harness)
    await new Promise((resolve) => setImmediate(resolve))
    let tree = render(Page, harness)
    assert(findAll(tree, (node) => node.type === 'div' && node.props.className === 'fv-error').length)
    assert.equal(findAll(tree, (node) => node.type === 'article' && node.props.className === 'fv-card').length, 0)
  } finally { cleanGlobals() }
})

test('favorites stylesheet supports desktop, tablet and two-column mobile layouts', async () => {
  const css = await fs.readFile(new URL('../src/pages/Favorites.css', import.meta.url), 'utf8')
  assert.match(css, /repeat\(5, minmax\(0, 1fr\)\)/)
  assert.match(css, /max-width: 1199px/)
  assert.match(css, /max-width: 991px/)
  assert.match(css, /max-width: 680px/)
  assert.match(css, /repeat\(2, minmax\(0,1fr\)\)/)
  assert.match(css, /max-width: 400px/)
})

test('favorites reuses homepage product card and image sizing styles', async () => {
  const page = await fs.readFile(new URL('../src/pages/Favorites.jsx', import.meta.url), 'utf8')
  const home = await fs.readFile(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8')
  const globalCss = await fs.readFile(new URL('../src/App.css', import.meta.url), 'utf8')

  assert.match(page, /home-product-card home-product-card-new fv-card/)
  assert.match(page, /home-product-image home-product-image-new fv-image-link/)
  assert.match(page, /home-product-info home-product-info-new fv-card-body/)
  assert.match(page, /home-product-price-row/)
  assert.match(page, /home-product-action-row/)
  assert.match(home, /home-product-image home-product-image-new/)
  assert.match(globalCss, /\.home-product-image-new\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1\.02/s)
})
