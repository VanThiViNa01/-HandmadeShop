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
  const hooks = { states: [], effects: [], stateCursor: 0, effectCursor: 0 }
  const categories = [
    { id: 1, name: 'Thú bông len', image_url: '/category/1.jpg' },
    { id: 2, name: 'Len & Dụng cụ', image_url: '/category/2.jpg' },
    { id: 3, name: 'Hoa len', image_url: '/category/3.jpg' },
    { id: 4, name: 'Túi len', image_url: '/category/4.jpg' },
    { id: 5, name: 'Phụ kiện len', image_url: '/category/5.jpg' },
    { id: 6, name: 'Móc khóa len', image_url: '/category/6.jpg' },
  ]
  const api = { async get(path) {
    if (path === '/products') return { data: { data: [] } }
    if (path === '/categories') return { data: { data: categories } }
    throw new Error(`Unexpected GET ${path}`)
  }, async post() { throw new Error('Unexpected POST') }, async delete() { throw new Error('Unexpected DELETE') } }
  globalThis.__productsHooks = {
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
    useMemo(factory) { return factory() },
  }
  const navigate = () => {}
  const params = new URLSearchParams('search=hoa%20len')
  globalThis.__productsRouter = { Link: 'a', useNavigate: () => navigate, useSearchParams: () => [params, () => {}] }
  globalThis.__productsApi = api
  globalThis.__productsImage = (path) => `resolved:${path}`
  globalThis.__productsHelpers = { applyFavoriteChange: (current) => current, getProductBadge: () => '', getProductRatingText: () => 'Chưa có đánh giá', toggleProductFavorite: async () => {} }
  globalThis.__productsRecommendationContext = { recordRecommendationInteraction() {} }
  globalThis.localStorage = { getItem: () => 'mock-jwt' }
  return { hooks }
}

function findAll(node, predicate, matches = []) {
  if (!node || typeof node !== 'object') return matches
  if (predicate(node)) matches.push(node)
  for (const child of React.Children.toArray(node.props?.children)) findAll(child, predicate, matches)
  return matches
}

function render(Component, harness) {
  harness.hooks.stateCursor = 0
  harness.hooks.effectCursor = 0
  return Component()
}

async function loadComponent() {
  let source = await fs.readFile(new URL('../src/pages/Products.jsx', import.meta.url), 'utf8')
  source = source
    .replace("import { useEffect, useMemo, useState } from 'react'", 'const {useEffect,useMemo,useState}=globalThis.__productsHooks')
    .replace("import { Link, useNavigate, useSearchParams } from 'react-router-dom'", 'const {Link,useNavigate,useSearchParams}=globalThis.__productsRouter')
    .replace("import api from '../services/api'", 'const api=globalThis.__productsApi')
    .replace("import { getImageSrc } from '../utils/imageUrl'", 'const getImageSrc=globalThis.__productsImage')
    .replace("import { applyFavoriteChange, getProductBadge, getProductRatingText, toggleProductFavorite } from '../utils/productCard'", 'const {applyFavoriteChange,getProductBadge,getProductRatingText,toggleProductFavorite}=globalThis.__productsHelpers')
    .replace("import { recordRecommendationInteraction } from '../utils/recommendationContext'", 'const {recordRecommendationInteraction}=globalThis.__productsRecommendationContext')
    .replace("import './Products.css'", '')
  const transformed = await transformWithOxc(source, 'Products.jsx', { jsx: { runtime: 'classic' } })
  const reactUrl = pathToFileURL(require.resolve('react')).href
  return (await import(`data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(reactUrl)};\n${transformed.code}`).toString('base64')}#${++version}`)).default
}

function cleanGlobals() { for (const key of ['__productsHooks', '__productsRouter', '__productsApi', '__productsImage', '__productsHelpers', '__productsRecommendationContext', 'localStorage']) delete globalThis[key] }

test('products page keeps category data and links connected to category filtering', async () => {
  const harness = createHarness()
  try {
    const Page = await loadComponent()
    render(Page, harness)
    await new Promise((resolve) => setImmediate(resolve))
    const tree = render(Page, harness)
    const cards = findAll(tree, (node) => node.type === 'a' && String(node.props.className).includes('products-category-card'))
    assert.equal(cards.length, 6)
    assert(cards.some((node) => node.props.to === '/products?search=hoa+len&category=3'))
    assert(findAll(tree, (node) => node.type === 'h1' && node.props.children === 'Những món đồ nhỏ xinh được làm bằng sự tỉ mỉ').length)
    assert(findAll(tree, (node) => node.type === 'small' && node.props.children === 'Chọn nhanh loại sản phẩm bạn muốn xem').length)
  } finally { cleanGlobals() }
})

test('products category styles are compact and responsive', async () => {
  const css = await fs.readFile(new URL('../src/pages/Products.css', import.meta.url), 'utf8')
  assert.match(css, /repeat\(6, minmax\(0, 1fr\)\)/)
  assert.match(css, /max-width: 1199px/)
  assert.match(css, /max-width: 640px/)
  assert.match(css, /repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(css, /max-width: none !important/)
})
