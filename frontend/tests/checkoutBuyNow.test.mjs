import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { transformWithOxc } from 'vite'
import { addressToCheckoutForm, applyMapAddressToCheckoutForm, formatCheckoutShippingAddress } from '../src/utils/addressBook.js'

const require = createRequire(import.meta.url)
const React = require('react')
let version = 0

function makeHarness(locationState, storedItems = [
  { cart_item_id: 100, product_id: 11, name: 'Hoa len', price: 50000, quantity: 1, subtotal: 50000, stock_quantity: 5, image_url: '' },
  { cart_item_id: 101, product_id: 12, name: 'Túi len', price: 80000, quantity: 1, subtotal: 80000, stock_quantity: 5, image_url: '' },
]) {
  const hooks = { states: [], refs: [], effects: [], cursor: 0, effectCursor: 0 }
  const calls = []
  const navigations = []
  const session = new Map([['checkoutCartItemIds', JSON.stringify([100])]])
  const product = { id: 40, name: 'Túi handmade', price: '125000.00', stock_quantity: 8, status: 'active', image_url: '/uploads/p.jpg' }
  const state = locationState
  const navigate = (path, options) => navigations.push({ path, options })
  const api = {
    async get(path) {
      calls.push({ method: 'get', path })
      if (path === '/products/40') return { data: { data: product } }
      if (path === '/cart') return { data: { data: { items: storedItems, total_amount: storedItems.reduce((s, item) => s + item.subtotal, 0) } } }
      throw new Error(`Unexpected GET ${path}`)
    },
    async post(path, payload) {
      calls.push({ method: 'post', path, payload })
      return { data: { data: { id: 55, order_code: 'DH000055', total_amount: '280000.00', payment_method: payload.payment_method, bank_transfer_config: { mode: 'demo' } } } }
    },
  }
  globalThis.__checkoutHooks = {
    lazy: React.lazy,
    Suspense: React.Suspense,
    useState(initial) {
      const i = hooks.cursor++
      if (!(i in hooks.states)) hooks.states[i] = initial
      return [hooks.states[i], (next) => { hooks.states[i] = typeof next === 'function' ? next(hooks.states[i]) : next }]
    },
    useRef(initial) {
      const i = hooks.cursor++
      if (!(i in hooks.refs)) hooks.refs[i] = { current: initial }
      return hooks.refs[i]
    },
    useMemo(factory) { hooks.cursor++; return factory() },
    useEffect(effect, deps) {
      const i = hooks.effectCursor++
      const previous = hooks.effects[i]
      if (!previous || !deps || deps.some((value, j) => value !== previous.deps?.[j])) {
        previous?.cleanup?.()
        hooks.effects[i] = { deps, cleanup: effect() }
      }
    },
  }
  globalThis.__checkoutRouter = { Link: 'a', useLocation: () => ({ state }), useNavigate: () => navigate }
  globalThis.__checkoutApi = api
  globalThis.__checkoutProgress = () => null
  globalThis.__checkoutPaymentLabels = { cod: 'Thanh toán khi nhận hàng', bank_transfer: 'Chuyển khoản ngân hàng' }
  globalThis.__checkoutImage = (value) => `resolved:${value}`
  globalThis.__checkoutAddressBook = { addressToCheckoutForm, applyMapAddressToCheckoutForm, formatCheckoutShippingAddress }
  globalThis.__checkoutNotifyOrderPlaced = () => {}
  return { hooks, calls, navigations, session, product, storedItems }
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

async function loadCheckout() {
  let source = await fs.readFile(new URL('../src/pages/Checkout.jsx', import.meta.url), 'utf8')
  source = source
    .replace("import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'", 'const {lazy,Suspense,useEffect,useMemo,useRef,useState}=globalThis.__checkoutHooks')
    .replace("import { Link, useLocation, useNavigate } from 'react-router-dom'", 'const {Link,useLocation,useNavigate}=globalThis.__checkoutRouter')
    .replace("import api from '../services/api'", 'const api=globalThis.__checkoutApi')
    .replace("import CheckoutProgress from '../components/CheckoutProgress'", 'const CheckoutProgress=globalThis.__checkoutProgress')
    .replace("import { PAYMENT_METHOD_LABELS } from '../constants/payment'", 'const PAYMENT_METHOD_LABELS=globalThis.__checkoutPaymentLabels')
    .replace("import { getImageSrc } from '../utils/imageUrl'", 'const getImageSrc=globalThis.__checkoutImage')
    .replace("import { notifyOrderPlaced } from '../utils/recommendationEvents'", 'const notifyOrderPlaced=globalThis.__checkoutNotifyOrderPlaced')
    .replace("import { addressToCheckoutForm, applyMapAddressToCheckoutForm, formatCheckoutShippingAddress } from '../utils/addressBook'", 'const {addressToCheckoutForm,applyMapAddressToCheckoutForm,formatCheckoutShippingAddress}=globalThis.__checkoutAddressBook')
    .replace("import './CheckoutAddress.css'", '')
    .replace("import './CheckoutVoucher.css'", '')
  const transformed = await transformWithOxc(source, 'Checkout.jsx', { jsx: { runtime: 'classic' } })
  const reactUrl = pathToFileURL(require.resolve('react')).href
  return (await import(`data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(reactUrl)};\n${transformed.code}`).toString('base64')}#${++version}`)).default
}

function render(Component, harness) {
  harness.hooks.cursor = 0
  harness.hooks.effectCursor = 0
  return Component()
}

function clearGlobals() {
  for (const key of ['__checkoutHooks', '__checkoutRouter', '__checkoutApi', '__checkoutProgress', '__checkoutPaymentLabels', '__checkoutImage', '__checkoutAddressBook', '__checkoutNotifyOrderPlaced']) delete globalThis[key]
}

async function fillDeliveryForm(tree) {
  const values = { receiver_name: 'Test Customer', receiver_phone: '0900000000', city: 'Đà Nẵng', ward: 'Phường Hải Châu I', address_detail: '1 Test Street' }
  for (const [name, value] of Object.entries(values)) {
    const field = find(tree, (node) => ['input', 'select'].includes(node.type) && node.props.name === name)
    assert(field, `missing field ${name}`)
    field.props.onChange({ target: { name, value } })
  }
  return values
}

test('Buy Now checkout posts only its product/quantity and preserves the old cart selection', async () => {
  const oldStorage = globalThis.localStorage
  const oldSessionStorage = globalThis.sessionStorage
  const oldWindow = globalThis.window
  const oldEvent = globalThis.Event
  const intent = { product_id: 40, quantity: 2, idempotency_key: 'b8b6b8a8-1c03-4e43-8a67-3e44ec201234' }
  const harness = makeHarness({ buyNowIntent: intent })
  globalThis.localStorage = { getItem: () => 'mock-token' }
  globalThis.sessionStorage = { getItem: (key) => harness.session.get(key) || null, setItem: (key, value) => harness.session.set(key, value), removeItem: (key) => harness.session.delete(key) }
  let cartEvents = 0
  globalThis.window = { dispatchEvent: () => { cartEvents += 1 } }
  globalThis.Event ||= class Event { constructor(type) { this.type = type } }
  try {
    const Checkout = await loadCheckout()
    let tree = render(Checkout, harness)
    await new Promise((resolve) => setImmediate(resolve))
    tree = render(Checkout, harness)
    assert(harness.calls.some((call) => call.path === '/products/40'))
    assert(!harness.calls.some((call) => call.path === '/cart'), 'Buy Now checkout does not load or mutate the cart')
    assert.equal(find(tree, (node) => node.type === 'a' && node.props.className === 'checkout-back-link').props.to, '/products/40')
    assert.equal(harness.session.get('checkoutCartItemIds'), JSON.stringify([100]), 'the prior cart checkout selection is retained')

    await fillDeliveryForm(tree)
    tree = render(Checkout, harness)
    const form = find(tree, (node) => node.type === 'form')
    await form.props.onSubmit({ preventDefault() {} })
    const orderCall = harness.calls.find((call) => call.path === '/orders/buy-now')
    assert(orderCall)
    assert.equal(orderCall.payload.product_id, 40)
    assert.equal(orderCall.payload.quantity, 2)
    assert.equal(orderCall.payload.idempotency_key, intent.idempotency_key)
    assert.equal('cart_item_ids' in orderCall.payload, false)
    assert.equal(cartEvents, 0)
    assert.equal(harness.session.has('checkoutCartItemIds'), true)
    assert.equal(harness.session.has('buyNowIntent'), false)
  } finally {
    clearGlobals()
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    if (oldSessionStorage === undefined) delete globalThis.sessionStorage
    else globalThis.sessionStorage = oldSessionStorage
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
    if (oldEvent === undefined) delete globalThis.Event
    else globalThis.Event = oldEvent
  }
})

test('checkout from cart continues to post selected cart IDs through the existing endpoint', async () => {
  const oldStorage = globalThis.localStorage
  const oldSessionStorage = globalThis.sessionStorage
  const oldWindow = globalThis.window
  globalThis.localStorage = { getItem: () => 'mock-token' }
  const harness = makeHarness({ checkoutMode: 'cart', selectedCartItemIds: [100] })
  globalThis.sessionStorage = { getItem: (key) => harness.session.get(key) || null, removeItem: (key) => harness.session.delete(key), setItem: (key, value) => harness.session.set(key, value) }
  globalThis.window = { dispatchEvent() {} }
  try {
    const Checkout = await loadCheckout()
    let tree = render(Checkout, harness)
    await new Promise((resolve) => setImmediate(resolve))
    tree = render(Checkout, harness)
    await fillDeliveryForm(tree)
    tree = render(Checkout, harness)
    await find(tree, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} })
    const orderCall = harness.calls.find((call) => call.path === '/orders')
    assert.deepEqual(orderCall.payload.cart_item_ids, [100])
    assert(!harness.calls.some((call) => call.path === '/orders/buy-now'))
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
