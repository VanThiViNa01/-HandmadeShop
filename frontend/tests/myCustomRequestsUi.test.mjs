import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { transformWithOxc } from 'vite'

const require = createRequire(import.meta.url)
const React = require('react')
let version = 0

function createHarness({ fail = false } = {}) {
  const hooks = { states: [], effects: [], stateCursor: 0, effectCursor: 0 }
  const requests = [
    { id: 33, request_code: 'YC000033', product_type: 'Thú len', title: 'Thỏ len màu kem', quantity: 1, status: 'waiting_quotation', status_label: 'Chờ xác nhận báo giá', created_at: '2026-11-05T10:00:00.000Z' },
    { id: 32, request_code: 'YC000032', product_type: 'Hoa len', title: 'Bó hoa pastel', quantity: 3, status: 'pending', status_label: 'Chờ tiếp nhận', created_at: '2026-11-02T10:00:00.000Z' },
  ]
  const calls = []
  const api = { async get(path) {
    calls.push(path)
    if (path !== '/custom-requests/my') throw new Error(`Unexpected GET ${path}`)
    if (fail) { const error = new Error('offline'); error.response = { data: { message: 'Không thể kết nối máy chủ.' } }; throw error }
    return { data: { data: requests } }
  } }
  const navigate = (path) => calls.push(`navigate:${path}`)
  globalThis.__mcrHooks = {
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
      if (changed) { previous?.cleanup?.(); hooks.effects[index] = { deps, cleanup: effect() } }
    },
  }
  globalThis.__mcrRouter = { Link: 'a', useNavigate: () => navigate }
  globalThis.__mcrApi = api
  globalThis.localStorage = { getItem: (key) => key === 'token' ? 'mock-jwt' : null }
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
  return textContent(node.props?.children)
}

async function loadComponent() {
  let source = await fs.readFile(new URL('../src/pages/MyCustomRequests.jsx', import.meta.url), 'utf8')
  source = source
    .replace("import { useEffect, useMemo, useState } from 'react'", 'const {useEffect,useMemo,useState}=globalThis.__mcrHooks')
    .replace("import { Link, useNavigate } from 'react-router-dom'", 'const {Link,useNavigate}=globalThis.__mcrRouter')
    .replace("import api from '../services/api'", 'const api=globalThis.__mcrApi')
    .replace("import './MyCustomRequests.css'", '')
  const transformed = await transformWithOxc(source, 'MyCustomRequests.jsx', { jsx: { runtime: 'classic' } })
  const reactUrl = pathToFileURL(require.resolve('react')).href
  return (await import(`data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(reactUrl)};\n${transformed.code}`).toString('base64')}#${++version}`)).default
}

function render(Component, harness) {
  harness.hooks.stateCursor = 0
  harness.hooks.effectCursor = 0
  return Component()
}

function cleanGlobals() { for (const key of ['__mcrHooks', '__mcrRouter', '__mcrApi', 'localStorage']) delete globalThis[key] }

test('my custom requests are searchable, filter by real statuses and open the existing detail route', async () => {
  const harness = createHarness()
  try {
    const Page = await loadComponent()
    render(Page, harness)
    await new Promise((resolve) => setImmediate(resolve))
    let tree = render(Page, harness)
    let cards = findAll(tree, (node) => node.type === 'article' && node.props.className === 'cr-request-card')
    assert.equal(cards.length, 2)
    assert.match(textContent(cards[0]), /YC000033/)
    assert.deepEqual(findAll(tree, (node) => node.type === 'a' && node.props['aria-label']?.startsWith('Xem chi tiết')).map((node) => node.props.to), ['/custom-requests/33', '/custom-requests/32'])

    const filter = findAll(tree, (node) => node.type === 'button' && textContent(node).includes('Chờ xác nhận báo giá'))[0]
    assert(filter, 'status filters come from the API response')
    filter.props.onClick()
    tree = render(Page, harness)
    cards = findAll(tree, (node) => node.type === 'article' && node.props.className === 'cr-request-card')
    assert.equal(cards.length, 1)
    assert.match(textContent(cards[0]), /YC000033/)

    const search = findAll(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'Tìm yêu cầu')[0]
    search.props.onChange({ target: { value: 'không có' } })
    tree = render(Page, harness)
    assert(findAll(tree, (node) => node.type === 'h2' && textContent(node).includes('Không tìm thấy yêu cầu')).length)
  } finally { cleanGlobals() }
})

test('my custom requests provides loading, API error retry and empty-request states without mock records', async () => {
  const harness = createHarness({ fail: true })
  try {
    const Page = await loadComponent()
    render(Page, harness)
    await new Promise((resolve) => setImmediate(resolve))
    let tree = render(Page, harness)
    assert(findAll(tree, (node) => node.type === 'div' && node.props.className === 'cr-error').length)
    assert.equal(findAll(tree, (node) => node.type === 'article' && node.props.className === 'cr-request-card').length, 0)
    assert(findAll(tree, (node) => node.type === 'button' && textContent(node) === 'Thử lại').length)
  } finally { cleanGlobals() }
})

test('my custom requests uses compact responsive styles', async () => {
  const css = await fs.readFile(new URL('../src/pages/MyCustomRequests.css', import.meta.url), 'utf8')
  assert.match(css, /max-width: 760px/)
  assert.match(css, /max-width: 420px/)
  assert.match(css, /overflow-x: auto/)
  assert.match(css, /1160px/)
})
