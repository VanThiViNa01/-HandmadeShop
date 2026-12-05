import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { transformWithOxc } from 'vite'

const require = createRequire(import.meta.url)
const React = require('react')
let version = 0

function createHarness() {
  const hooks = { states: [], effects: [], refs: [], stateCursor: 0, effectCursor: 0, refCursor: 0 }
  const orders = [
    { id: 92, order_code: 'DH000092', order_status: 'shipping', order_status_label: 'Đang giao hàng', payment_status: 'pending', payment_method: 'bank_transfer', total_amount: 180000, created_at: '2026-11-05T12:00:00.000Z' },
    { id: 91, order_code: 'DH000091', custom_request_id: 24, custom_request_code: 'YC000024', order_status: 'processing', order_status_label: 'Đang làm sản phẩm handmade', payment_status: 'deposit_paid', payment_method: 'bank_transfer', total_amount: 250000, created_at: '2026-11-03T12:00:00.000Z' },
  ]
  const calls = []
  const api = {
    async get(path) {
      calls.push(path)
      if (path === '/orders') return { data: { data: orders } }
      if (path === '/orders/92') return { data: { data: { ...orders[0], items: [{ id: 1, product_id: 7, product_name: 'Hoa len nhỏ', image_url: '/flower.jpg', quantity: 2, price: 90000, subtotal: 180000 }] } } }
      if (path === '/orders/91') return { data: { data: { ...orders[1], items: [{ id: 2, product_id: null, product_name: 'Mẫu handmade', quantity: 1, price: 250000, subtotal: 250000 }] } } }
      if (path === '/products') return { data: { data: [] } }
      throw new Error(`Unexpected GET ${path}`)
    },
    async post() { throw new Error('Unexpected POST') },
  }

  globalThis.__coHooks = {
    useState(initial) {
      const index = hooks.stateCursor++
      if (!(index in hooks.states)) hooks.states[index] = initial
      return [hooks.states[index], (next) => { hooks.states[index] = typeof next === 'function' ? next(hooks.states[index]) : next }]
    },
    useMemo(factory) { return factory() },
    useRef(initial) { const index = hooks.refCursor++; return hooks.refs[index] ||= { current: initial } },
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
  const navigate = (path) => calls.push(`navigate:${path}`)
  globalThis.__coRouter = { Link: 'a', useNavigate: () => navigate }
  globalThis.__coApi = api
  globalThis.__coGetImageSrc = (path) => `resolved:${path}`
  globalThis.__coRecommendations = () => []
  globalThis.__coProductHelpers = {
    applyFavoriteChange: (current) => current,
    getProductBadge: () => '',
    getProductRatingText: () => 'Chưa có đánh giá',
    toggleProductFavorite: async () => {},
  }
  globalThis.__coNotifyOrderCompleted = () => {}
  globalThis.__coRecommendationContext = { recordRecommendationInteraction() {} }
  globalThis.localStorage = { getItem: (key) => key === 'token' ? 'mock-jwt' : null }
  globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
  globalThis.window = { setInterval: () => 1, clearInterval() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} }
  return { hooks, calls }
}

function findAll(node, predicate, matches = []) {
  if (!node || typeof node !== 'object') return matches
  if (predicate(node)) matches.push(node)
  for (const child of React.Children.toArray(node.props?.children)) findAll(child, predicate, matches)
  return matches
}

function textContent(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join(' ')
  return `${textContent(node.props?.children)}`
}

async function loadComponent() {
  let source = await fs.readFile(new URL('../src/pages/Orders.jsx', import.meta.url), 'utf8')
  source = source
    .replace("import { useEffect, useMemo, useRef, useState } from 'react'", 'const {useEffect,useMemo,useRef,useState}=globalThis.__coHooks')
    .replace("import { Link, useNavigate } from 'react-router-dom'", 'const {Link,useNavigate}=globalThis.__coRouter')
    .replace("import api from '../services/api'", 'const api=globalThis.__coApi')
    .replace("import { getImageSrc } from '../utils/imageUrl'", 'const getImageSrc=globalThis.__coGetImageSrc')
    .replace("import { getCategoryAwareRecommendations } from '../utils/recommendProducts'", 'const getCategoryAwareRecommendations=globalThis.__coRecommendations')
    .replace("import { notifyOrderCompleted } from '../utils/recommendationEvents'", 'const notifyOrderCompleted=globalThis.__coNotifyOrderCompleted')
    .replace("import { recordRecommendationInteraction } from '../utils/recommendationContext'", 'const {recordRecommendationInteraction}=globalThis.__coRecommendationContext')
    .replace("import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'", 'const {applyFavoriteChange,getProductBadge,getProductRatingText,toggleProductFavorite}=globalThis.__coProductHelpers')
    .replace("import './Orders.css'", '')
  const transformed = await transformWithOxc(source, 'Orders.jsx', { jsx: { runtime: 'classic' } })
  const reactUrl = pathToFileURL(require.resolve('react')).href
  return (await import(`data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(reactUrl)};\n${transformed.code}`).toString('base64')}#${++version}`)).default
}

function render(Component, harness) {
  harness.hooks.stateCursor = 0
  harness.hooks.effectCursor = 0
  harness.hooks.refCursor = 0
  return Component()
}

function cleanGlobals() {
  for (const key of ['__coHooks', '__coRouter', '__coApi', '__coGetImageSrc', '__coRecommendations', '__coProductHelpers', '__coNotifyOrderCompleted', '__coRecommendationContext', 'localStorage', 'document', 'window']) delete globalThis[key]
}

test('orders page filters by actual order status and searches order codes without mixing payment status', async () => {
  const harness = createHarness()
  try {
    const Orders = await loadComponent()
    render(Orders, harness)
    await new Promise((resolve) => setImmediate(resolve))
    let tree = render(Orders, harness)

    assert.equal(findAll(tree, (node) => node.type === 'article' && node.props.className === 'co-order-card').length, 2)
    assert(findAll(tree, (node) => node.type === 'span' && node.props.className === 'co-badge is-payment').some((node) => textContent(node) === 'Đã thanh toán cọc'))
    assert(findAll(tree, (node) => node.type === 'span' && node.props.className === 'co-badge is-shipping').some((node) => textContent(node) === 'Đang giao hàng'))

    const processingFilter = findAll(tree, (node) => node.type === 'button' && textContent(node).includes('Đang làm sản phẩm handmade'))[0]
    assert(processingFilter, 'filter chips are derived from statuses returned by the API')
    processingFilter.props.onClick()
    tree = render(Orders, harness)
    assert.equal(findAll(tree, (node) => node.type === 'article' && node.props.className === 'co-order-card').length, 1)
    assert(findAll(tree, (node) => node.type === 'strong' && textContent(node) === 'DH000091').length === 1)

    const search = findAll(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'Tìm theo mã đơn hàng')[0]
    search.props.onChange({ target: { value: 'not-found' } })
    tree = render(Orders, harness)
    assert(findAll(tree, (node) => node.type === 'h2' && textContent(node).includes('Không tìm thấy đơn hàng')).length === 1)
    assert(findAll(tree, (node) => node.type === 'button' && textContent(node) === 'Xóa bộ lọc').length === 1)
  } finally { cleanGlobals() }
})

test('orders page keeps newest-first order and links to existing detail route', async () => {
  const harness = createHarness()
  try {
    const Orders = await loadComponent()
    render(Orders, harness)
    await new Promise((resolve) => setImmediate(resolve))
    const tree = render(Orders, harness)
    const cards = findAll(tree, (node) => node.type === 'article' && node.props.className === 'co-order-card')
    assert.match(textContent(cards[0]), /DH000092/)
    assert.match(textContent(cards[1]), /DH000091/)
    const detailLinks = findAll(tree, (node) => node.type === 'a' && node.props.className === 'co-detail-button')
    assert.deepEqual(detailLinks.map((node) => node.props.to), ['/orders/92', '/orders/91'])
    assert(!findAll(tree, (node) => node.type === 'a' && /Mua lại|Liên hệ shop/.test(textContent(node))).length)
  } finally { cleanGlobals() }
})

test('orders page styles provide responsive layouts for mobile, tablet and desktop widths', async () => {
  const css = await fs.readFile(new URL('../src/pages/Orders.css', import.meta.url), 'utf8')
  assert.match(css, /max-width: 760px/)
  assert.match(css, /max-width: 420px/)
  assert.match(css, /grid-template-columns: minmax\(0,1fr\) auto/)
  assert.match(css, /overflow-x: auto/)
  assert.match(css, /1160px/)
})
