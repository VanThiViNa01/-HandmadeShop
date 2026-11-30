// Run with: node --max-old-space-size=256 --test tests/handmadeV2ReadOnly.test.mjs
// No application server, database or network access. Vite only transforms JSX.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'

const root = process.env.HANDMADE_FRONTEND_TEST_ROOT || fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(path.join(root, 'package.json'))
const React = (await import(pathToFileURL(require.resolve('react')).href)).default
const { renderToStaticMarkup } = await import(pathToFileURL(require.resolve('react-dom/server')).href)
const { transformWithOxc } = await import(pathToFileURL(require.resolve('vite')).href)
const source = name => fs.readFileSync(path.join(root, 'src', name), 'utf8')
const uri = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
async function compile(code, name) {
  const result = await transformWithOxc(code, name, { jsx: { runtime: 'classic' } })
  return uri(`import React from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)};\n` + result.code)
}
const viewsUri = await compile(source('components/HandmadeV2ReadViews.jsx'), 'HandmadeV2ReadViews.jsx')
const views = await import(viewsUri)
const progressUri = await compile(source('components/HandmadeFourStepProgress.jsx'), 'HandmadeFourStepProgress.jsx')
const { default: HandmadeFourStepProgress } = await import(progressUri)
const progress = { requiresReview: false, currentStep: 2, steps: Array.from({ length: 8 }, (_, i) => ({ number: i + 1, label: 'Bước ' + (i + 1), status: i === 0 ? 'completed' : 'waiting' })) }
const html = node => renderToStaticMarkup(node)

test('read-only views render backend evidence without creating action controls', () => {
  const result = html(React.createElement(views.HandmadeV2Progress, { progress }))
  assert.equal((result.match(/<li /g) || []).length, 4)
  assert.match(result, /aria-current="step"/)
  assert.doesNotMatch(result, /<button|<form/)
  const invalid = html(React.createElement(views.HandmadeV2Progress, { progress: { ...progress, requiresReview: true } }))
  assert.doesNotMatch(invalid, /<li /)
  const sample = html(React.createElement(views.HandmadeV2Samples, { detail: { selectedOptionId: '2', options: [{ id: '2', title: 'Túi len', imageUrl: '/sample.svg' }] } }))
  assert.match(sample, /Khách đã chọn/)
  assert.doesNotMatch(sample, /<button|<form/)
  const quote = html(React.createElement(views.HandmadeV2Quotation, { quotation: { version: 1, total: '240001.00' } }))
  assert.match(quote, /240\.001,00 đ/)
  assert.doesNotMatch(quote, /<button|<form/)
})

test('Handmade V2 payment card uses API status and amounts, and reports missing remaining amount honestly', () => {
  const base = { id: 41, orderCode: 'DH000041', status: 'processing', sampleId: '8', quoteId: '9', subtotal: '400000.00', shippingFee: '30000.00', total: '430000.00', deposit: '200000.00', balance: '230000.00' }
  const unpaid = html(React.createElement(views.HandmadeV2Order, { order: { ...base, paymentStatus: 'unpaid', collected: '0.00' } }))
  assert.match(unpaid, /Chưa thanh toán/)
  assert.match(unpaid, /0,00 đ/)
  assert.match(unpaid, /Chưa được API cung cấp/)
  assert.match(unpaid, /href="\/orders\/41"/)
  assert.doesNotMatch(unpaid, /Khoản cọc đang chờ thanh toán/)

  const deposit = html(React.createElement(views.HandmadeV2Order, { order: { ...base, paymentStatus: 'deposit_paid', collected: '200000.00', remainingAmount: '230000.00' } }))
  assert.match(deposit, /Đã thanh toán cọc/)
  assert.match(deposit, /200\.000,00 đ/)
  assert.match(deposit, /230\.000,00 đ/)

  const paid = html(React.createElement(views.HandmadeV2Order, { order: { ...base, paymentStatus: 'paid', collected: '430000.00', remaining_amount: '0.00' } }))
  assert.match(paid, /Đã thanh toán đủ/)
  assert.match(paid, /430\.000,00 đ/)
  assert.match(paid, /0,00 đ/)

  const unknown = html(React.createElement(views.HandmadeV2Order, { order: { ...base, paymentStatus: 'unexpected' } }))
  assert.match(unknown, /Chưa xác minh trạng thái thanh toán/)
  assert.match(unknown, /Chưa được API cung cấp/)
})

test('four-step Handmade progress completes only when API order status is completed, independent of payment', () => {
  const pending = html(React.createElement(HandmadeFourStepProgress, { request: { status: 'quotation_confirmed', order: { order_status: 'processing', payment_status: 'paid' } } }))
  assert.match(pending, /class="request-timeline-step current"[^>]*aria-current="step"/) 
  assert.match(pending, /Đang xử lý/)
  const shipping = html(React.createElement(HandmadeFourStepProgress, { request: { status: 'quotation_confirmed', order: { order_status: 'shipping', payment_status: 'paid' } } }))
  assert.match(shipping, /class="request-timeline-step current"[^>]*aria-current="step"/)

  const complete = html(React.createElement(HandmadeFourStepProgress, { request: { status: 'quotation_confirmed', order: { order_status: 'completed', payment_status: 'unpaid' } } }))
  assert.match(complete, /<strong>Đặt hàng, thanh toán và giao hàng<\/strong><small>Hoàn thành<\/small>/)
  assert.doesNotMatch(complete, /<strong>Đặt hàng, thanh toán và giao hàng<\/strong><small>Đang xử lý<\/small>/)
  const delivered = html(React.createElement(HandmadeFourStepProgress, { request: { status: 'quotation_confirmed', order: { order_status: 'delivered', payment_status: 'unpaid' } } }))
  assert.match(delivered, /<strong>Đặt hàng, thanh toán và giao hàng<\/strong><small>Hoàn thành<\/small>/)
})

test('legacy confirmed quotation without a linked order has the preparation notice condition', () => {
  const detailPage = source('pages/CustomRequestDetail.jsx')
  assert.match(detailPage, /request\.order\s*\?\s*\(/)
  assert.match(detailPage, /:\s*request\.status\s*===\s*'quotation_confirmed'\s*&&\s*depositFlow\.available\s*===\s*false\s*\?/)
  assert.match(detailPage, /Đã xác nhận báo giá\. Cửa hàng đang chuẩn bị bước tiếp theo cho bạn\./)
})

test('production reader handles legacy, V2, review, errors, retry and route races using GET only', async () => {
  let states = [], cursor = 0, deps, cleanup, pendingEffect
  const calls = []
  globalThis.__handmadeReadHooks = {
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = initial
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useEffect(effect, next) {
      if (!deps || next.some((value, i) => value !== deps[i])) {
        cleanup?.(); deps = next; pendingEffect = effect
      }
    },
  }
  globalThis.__handmadeReadApi = { get(url, config) {
    return new Promise((resolve, reject) => calls.push({ url, config, resolve, reject }))
  } }
  let code = source('components/HandmadeV2ReadOnly.jsx')
    .replace("import HandmadeCombined from './HandmadeCombined'", 'const HandmadeCombined=()=>null').replaceAll('import.meta.env.VITE_HANDMADE_TEST_COMBINED',"'false'")
    .replace("import HandmadeV2Actions from './HandmadeV2Actions'", 'const HandmadeV2Actions = () => null')
    .replaceAll('import.meta.env.VITE_HANDMADE_TEST_ACTIONS', "'false'")
    .replace("import { useEffect, useState } from 'react'", 'const { useEffect, useState } = globalThis.__handmadeReadHooks')
    .replace("import api from '../services/api'", 'const api = globalThis.__handmadeReadApi')
    .replace("from './HandmadeV2ReadViews'", `from ${JSON.stringify(viewsUri)}`)
    .replace("import './HandmadeV2ReadOnly.css'", '')
  const Reader = (await import(await compile(code, 'HandmadeV2ReadOnly.jsx'))).OriginalHandmadeV2ReadOnly
  let props = { request: { id: 7 } }
  const render = () => { cursor = 0; const node = Reader(props); if (pendingEffect) { const effect = pendingEffect; pendingEffect = null; cleanup = effect() } return node }
  const settle = async data => { calls.at(-1).resolve({ data: { success: true, data } }); await new Promise(resolve => setImmediate(resolve)) }
  const data = (classification, extra = {}) => ({ request: { id: props.request.id }, classification, requiresReview: false, ...extra })
  assert.match(html(render()), /Đang đọc/)
  assert.equal(calls.at(-1).url, '/custom-requests/7/workflow-detail')
  await settle(data('legacy')); assert.equal(render(), null)
  props = { request: { id: 8 }, adminView: true }; render()
  assert.equal(calls.at(-1).url, '/custom-requests/admin/8/workflow-detail')
  const detail = { batch: { source: 'DEMO' }, options: [{ id: '21', title: 'Túi len đã lưu', imageUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }], selectedOptionId: '21',
    shopDecision: { decision: 'approved', sampleId: '21', at: '2026-10-27T03:00:00.000Z' },
    adjustments: [{ id: '7', reason: 'Đổi sang màu tím', at: '2026-10-27T03:00:00.000Z' }],
    quotation: { version: 1, total: '240001.00', status: 'rejected', rejectionReason: 'Chi phí chưa phù hợp' } }
  await settle(data('v2', { progress, detail, writesEnabled: true, allowedActions: ['SEND_QUOTATION'] }))
  let node = render(); let output = html(node)
  assert.equal((output.match(/<li /g) || []).length, 4)
  assert.match(output, /Túi len đã lưu/); assert.match(output, /Khách đã chọn/); assert.match(output, /Shop đã xác nhận/)
  assert.match(output, /Đổi sang màu tím/); assert.match(output, /240\.001,00 đ/); assert.match(output, /Chi phí chưa phù hợp/)
  assert.equal((output.match(/<button/g) || []).length, 1) // Refresh GET only, regardless of server write hints.
  assert.doesNotMatch(output, /<form/)
  const findButton = value => {
    if (!value || typeof value !== 'object') return null
    if (value.type === 'button') return value
    for (const child of React.Children.toArray(value.props?.children)) { const found = findButton(child); if (found) return found }
    return null
  }
  findButton(node).props.onClick(); assert.match(html(render()), /Đang đọc/)
  await settle(data('requiresReview', { requiresReview: true })); assert.doesNotMatch(html(render()), /<li /)
  props = { request: { id: 9 } }; render(); const stale = calls.at(-1)
  props = { request: { id: 10 } }; render(); assert.equal(stale.config.signal.aborted, true)
  stale.resolve({ data: { success: true, data: { request: { id: 9 }, classification: 'v2', requiresReview: false, progress } } })
  await new Promise(resolve => setImmediate(resolve)); assert.match(html(render()), /Đang đọc/)
  await settle(data('v2', { request: { id: 999 }, progress })); assert.match(html(render()), /Chưa thể đọc/)
  for (const status of [401, 403, 404, 500]) {
    findButton(render()).props.onClick(); render()
    calls.at(-1).reject({ response: { status } }); await new Promise(resolve => setImmediate(resolve))
    assert.match(html(render()), /Chưa thể đọc/)
    assert.doesNotMatch(html(render()), /<li /)
  }
  cleanup?.()
  delete globalThis.__handmadeReadHooks
  delete globalThis.__handmadeReadApi
})

