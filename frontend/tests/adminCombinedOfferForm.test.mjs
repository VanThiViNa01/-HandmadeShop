import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { transformWithOxc } from 'vite'

const require = createRequire(import.meta.url)
const file = new File(['mock-jpg-content'], 'design.jpg', { type: 'image/jpeg' })
const replacementFile = new File(['replacement-jpg-content'], 'design-revised.jpg', { type: 'image/jpeg' })

async function mountAdminOffer({ apiResponse } = {}) {
  const states = []
  const refs = []
  let cursor = 0
  let refCursor = 0
  let effectCursor = 0
  let pendingPreviewEffect
  let previewCleanup
  const posted = []
  const request = { id: 27, status: 'accepted', title: 'Túi mẫu', quantity: 1, images: [], quotation_history: [] }
  const useState = initial => {
    const index = cursor++
    if (!(index in states)) states[index] = initial
    return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
  }
  globalThis.__adminOfferHooks = {
    useState,
    useRef: initial => refs[refCursor++] ||= { current: initial },
    useMemo: fn => fn(),
    useEffect: effect => { if (effectCursor++ === 0) pendingPreviewEffect = effect },
  }
  globalThis.__adminOfferApi = {
    async get(url) {
      if (url.endsWith('/combined-offer-capability')) return { data: { data: { enabled: true, combinedSchemaReady: true } } }
      return { data: { data: request } }
    },
    async post(url, payload) { posted.push({ url, payload }); return apiResponse }
  }
  globalThis.__adminOfferUtils = await import('../src/utils/vndMoney.js')
  globalThis.__adminOfferImage = await import('../src/utils/customRequestImage.js')
  globalThis.__adminOfferNavigate = () => {}
  globalThis.__adminOfferParams = () => ({ id: '27' })

  let source = await fs.readFile(new URL('../src/pages/AdminCustomRequestDetail.jsx', import.meta.url), 'utf8')
  source = source.replace("import './AdminCustomRequestDetail.css'", '')
    .replace("import { Link, useParams } from 'react-router-dom'", "const Link=props=>React.createElement('a',props);const useParams=globalThis.__adminOfferParams")
    .replace("import { useEffect, useState } from 'react'", 'const {useEffect,useState}=globalThis.__adminOfferHooks;const useRef=globalThis.__adminOfferHooks.useRef')
    .replace("import ConfirmDialog from '../components/ConfirmDialog'", 'const ConfirmDialog=()=>null')
    .replace("import DesignSamples from '../components/DesignSamples'", 'const DesignSamples=()=>null')
    .replace("import RequestChat from '../components/RequestChat'", 'const RequestChat=()=>null')
    .replace("import HandmadeWorkflow from '../components/HandmadeWorkflow'", 'const HandmadeWorkflow=()=>null')
    .replace("import HandmadeV2ReadOnly from '../components/HandmadeV2ReadOnly'", 'const HandmadeV2ReadOnly=()=>null')
    .replace("import HandmadeFourStepProgress from '../components/HandmadeFourStepProgress'", 'const HandmadeFourStepProgress=()=>null')
    .replace("import { AdminHandmadeDepositPanel } from '../components/HandmadeDepositPanels'", 'const AdminHandmadeDepositPanel=()=>null')
    .replace("import { readAdminDepositIntent } from '../utils/handmadeDepositFlow'", 'const readAdminDepositIntent=()=>null')
    .replace("import api from '../services/api'", 'const api=globalThis.__adminOfferApi')
    .replace("import { isSelectedAiCustomRequestImage } from '../utils/customRequestImage'", 'const {isSelectedAiCustomRequestImage}=globalThis.__adminOfferImage')
    .replace("import { formatVnd, formatVndCents, handmadeDepositCents, parseVndCents, vndCentsToDecimal } from '../utils/vndMoney'", 'const {formatVnd,formatVndCents,handmadeDepositCents,parseVndCents,vndCentsToDecimal}=globalThis.__adminOfferUtils')
    .replace("import './AdminCustomRequestDetail.css'", '')
    .replaceAll('import.meta.env.VITE_API_URL', "'http://localhost:3000/api'")
  source += `\n// test-module-${Math.random()}`
  const output = await transformWithOxc(source, 'AdminCustomRequestDetail.jsx', { jsx: { runtime: 'classic' } })
  const url = `data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)};\n${output.code}`).toString('base64')}`
  const Component = (await import(url)).default

  states[0] = request
  states[13] = false
  states[14] = { enabled: true, combinedSchemaReady: true }
  const render = () => { cursor = 0; refCursor = 0; effectCursor = 0; pendingPreviewEffect = undefined; return Component() }
  const flushPreviewEffect = () => { previewCleanup?.(); previewCleanup = pendingPreviewEffect?.() || undefined }
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return null
    if (predicate(node)) return node
    for (const child of React.Children.toArray(node.props?.children)) {
      const match = find(child, predicate)
      if (match) return match
    }
    return null
  }
  const tree = render()
  const fields = ['unit_price', 'quantity', 'shipping_fee'].map(name => find(tree, node => node.type === 'input' && node.props.name === name))
  const imageInput = find(tree, node => node.type === 'input' && node.props.type === 'file')
  const form = find(tree, node => node.type === 'form' && node.props.className === 'legacy-combined-offer-form')
  return { states, posted, render, flushPreviewEffect, find, fields, imageInput, form, file, tree }
}

async function cleanup() {
  for (const key of ['__adminOfferHooks', '__adminOfferApi', '__adminOfferUtils', '__adminOfferImage', '__adminOfferNavigate', '__adminOfferParams']) delete globalThis[key]
}

test('admin form previews/replaces the selected image, recalculates totals, and confirms the linked sample and quotation response', async () => {
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = selectedFile => `blob:mock-${selectedFile.name}`
  URL.revokeObjectURL = () => {}
  const apiResponse = { status: 201, data: { success: true, data: {
    request_id: 27, request_status: 'waiting_design_approval',
    sample: { id: 81, image_url: '/uploads/design-samples/27-design.jpg', status: 'pending' },
    quotation: { id: 91, design_sample_id: 81, quotation_code: 'BG000091', status: 'sent' },
  } } }
  try {
    const page = await mountAdminOffer({ apiResponse })
    page.imageInput.props.onChange({ target: { files: [file] } })
    page.render()
    page.flushPreviewEffect()
    let tree = page.render()
    const preview = page.find(tree, node => node.type === 'img' && node.props.alt?.includes('Xem trước mẫu thiết kế'))
    assert.equal(preview?.props.src, 'blob:mock-design.jpg')
    page.imageInput.props.onChange({ target: { files: [replacementFile] } })
    page.render()
    page.flushPreviewEffect()
    tree = page.render()
    const replacementPreview = page.find(tree, node => node.type === 'img' && node.props.alt?.includes('Xem trước mẫu thiết kế'))
    assert.equal(replacementPreview?.props.src, 'blob:mock-design-revised.jpg')

    for (const [input, value] of [[page.fields[0], '400000'], [page.fields[1], '1'], [page.fields[2], '0']]) {
      input.props.onChange({ target: { name: input.props.name, value } })
    }
    tree = page.render()
    const totals = page.find(tree, node => node.type === 'div' && node.props.className === 'legacy-combined-offer-totals')
    const totalValues = React.Children.toArray(totals.props.children).map(card => React.Children.toArray(card.props.children).find(child => child?.type === 'strong')?.props.children)
    assert.deepEqual(totalValues, ['400.000đ', '400.000đ', '200.000đ'])

    const liveForm = page.find(tree, node => node.type === 'form' && node.props.className === 'legacy-combined-offer-form')
    await liveForm.props.onSubmit({ preventDefault() {} })
    assert.equal(page.posted.length, 1)
    assert.equal(page.posted[0].url, '/custom-requests/admin/27/combined-offer')
    assert.equal(page.posted[0].payload.get('image').name, 'design-revised.jpg')
    assert.equal(page.posted[0].payload.get('unit_price'), '400000.00')
    assert.match(page.states[9], /Đã gửi mẫu thiết kế và báo giá BG000091/)
  } finally {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
    await cleanup()
  }
})

test('admin form does not show success if backend omits confirmation that sample and quotation were saved together', async () => {
  const page = await mountAdminOffer({ apiResponse: { status: 201, data: { success: true, data: { sample: { id: 81 } } } } })
  try {
    page.imageInput.props.onChange({ target: { files: [file] } })
    for (const [input, value] of [[page.fields[0], '400000'], [page.fields[1], '1'], [page.fields[2], '0']]) {
      input.props.onChange({ target: { name: input.props.name, value } })
    }
    const tree = page.render()
    const form = page.find(tree, node => node.type === 'form' && node.props.className === 'legacy-combined-offer-form')
    await form.props.onSubmit({ preventDefault() {} })
    assert.equal(page.states[9], '')
    assert.match(page.states[8], /Máy chủ chưa xác nhận/)
    assert.equal(page.posted.length, 1)
  } finally { await cleanup() }
})
