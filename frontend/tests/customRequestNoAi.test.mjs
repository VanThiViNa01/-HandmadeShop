import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import React from 'react'
import { transformWithOxc } from 'vite'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = path.join(projectRoot, 'src/pages/CustomRequest.jsx')
const require = createRequire(import.meta.url)

async function renderCustomRequest(captured, post = async () => ({ data: { data: { preview_id: 'preview', options: [] } } }), resize = async () => new File(['resized'], 'ai-reference.jpg', { type: 'image/jpeg' }), get = async () => ({ data: { data: { used: 0, remaining: 3, max: 3, windowHours: 24 } } })) {
  const source = await fs.readFile(sourcePath, 'utf8')
  const states = []
  const refs = []
  let stateCursor = 0
  let refCursor = 0
  let effectCursor = 0
  const effectsRun = new Set()
  globalThis.__customRequestHooks = {
    useState(initial) {
      const index = stateCursor++
      if (!(index in states)) states[index] = initial
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useRef(initial) {
      const index = refCursor++
      return refs[index] ||= { current: initial }
    },
    useMemo: callback => callback(),
    useEffect(callback) {
      const index = effectCursor++
      if (!effectsRun.has(index)) { effectsRun.add(index); callback() }
    },
  }
  globalThis.__customRequestSubmit = async args => {
    captured.push(args)
    return { id: 81, request_code: 'YC-TEST-81' }
  }
  globalThis.__customRequestApi = { post, get }
  globalThis.__customRequestResize = resize
  globalThis.__customRequestNavigate = value => { globalThis.__customRequestLastNavigation = value }
  let code = source
    .replace("import { useEffect, useMemo, useRef, useState } from 'react'", 'const {useEffect,useMemo,useRef,useState}=globalThis.__customRequestHooks')
    .replace("import { Link, useNavigate } from 'react-router-dom'", 'const Link=props=>React.createElement(\'a\',props);const useNavigate=()=>globalThis.__customRequestNavigate')
    .replace("import api from '../services/api'", 'const api=globalThis.__customRequestApi')
    .replace("import { submitHandmade } from '../services/handmadeSubmit'", 'const submitHandmade=globalThis.__customRequestSubmit')
    .replace("import { resizeAiTestReference } from '../utils/resizeAiTestReference'", 'const resizeAiTestReference=globalThis.__customRequestResize')
    .replace("import { getImageSrc } from '../utils/imageUrl'", 'const getImageSrc=value=>value')
    .replace("import './CustomRequestSimple.css'", '')
  const transformed = await transformWithOxc(code, 'CustomRequest.jsx', { jsx: { runtime: 'classic' } })
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)};\n${transformed.code}`).toString('base64')}#${Date.now()}-${Math.random()}`
  const Component = (await import(moduleUrl)).default
  const render = () => {
    stateCursor = 0
    refCursor = 0
    effectCursor = 0
    return Component()
  }
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return null
    if (predicate(node)) return node
    for (const child of React.Children.toArray(node.props?.children)) {
      const match = find(child, predicate)
      if (match) return match
    }
    return null
  }
  const collect = (node, predicate, matches = []) => {
    if (!node || typeof node !== 'object') return matches
    if (predicate(node)) matches.push(node)
    for (const child of React.Children.toArray(node.props?.children)) collect(child, predicate, matches)
    return matches
  }
  return { render, find, collect, states }
}

function fillRequiredFields(ui) {
  const values = { title: 'Túi len theo yêu cầu', description: 'Túi màu kem, quai xanh', color: 'Kem và xanh', size: '20 cm' }
  for (const [name, value] of Object.entries(values)) {
    ui.find(ui.render(), node => node.type === (name === 'description' ? 'textarea' : 'input') && node.props.name === name)
      .props.onChange({ target: { name, value } })
  }
}

test('customer AI section reuses preview API and the description field already in the request form', async () => {
  const source = await fs.readFile(sourcePath, 'utf8')
  assert.match(source, /AI gợi ý thiết kế/)
  assert.match(source, /Tạo 3 mẫu thiết kế/)
  assert.match(source, /\/custom-requests\/ai-design-previews/)
  assert.match(source, /\/custom-requests\/ai-design-previews\/quota/)
  assert.match(source, /Còn \$\{aiQuota\.remaining\}\/\$\{aiQuota\.max\} lượt trong 24 giờ/)
  assert.doesNotMatch(source, /Mô tả thêm cho AI|Phân tích ý tưởng/)
})

test('customer page reads and displays remaining turns from the authenticated quota status API only', async () => {
  const getCalls = []
  const ui = await renderCustomRequest([], undefined, undefined, async url => {
    getCalls.push(url)
    return { data: { data: { used: 2, remaining: 1, max: 3, windowHours: 24 } } }
  })
  ui.render()
  await new Promise(resolve => setImmediate(resolve))
  const tree = ui.render()
  assert.deepEqual(getCalls, ['/custom-requests/ai-design-previews/quota'])
  assert.ok(ui.find(tree, node => node.props?.className?.includes('lnm-ai-quota') && node.props.children === 'Còn 1/3 lượt trong 24 giờ'))
});

test('customer can submit a text-only handmade request through the existing submit flow', async () => {
  const captured = []
  const oldStorage = globalThis.localStorage
  globalThis.localStorage = { getItem: key => key === 'token' ? 'test-token' : null }
  try {
    const ui = await renderCustomRequest(captured)
    fillRequiredFields(ui)
    await ui.find(ui.render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.equal(captured.length, 1)
    assert.deepEqual(captured[0].images, [])
    assert.equal(captured[0].form.description, 'Túi màu kem, quai xanh')
    assert.deepEqual(Object.keys(captured[0]).sort(), ['aiOptionIndex', 'aiPreviewId', 'aiSelectionRequired', 'api', 'form', 'images'])
    assert.equal(captured[0].aiPreviewId, '')
    assert.equal(captured[0].aiOptionIndex, undefined)
    assert.equal(captured[0].aiSelectionRequired, false)
    assert.equal(globalThis.__customRequestLastNavigation, '/custom-requests/81')
  } finally {
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    delete globalThis.__customRequestHooks
    delete globalThis.__customRequestSubmit
    delete globalThis.__customRequestApi
    delete globalThis.__customRequestResize
    delete globalThis.__customRequestNavigate
    delete globalThis.__customRequestLastNavigation
  }
})

test('reference images can be added, removed and submitted without losing form data', async () => {
  const captured = []
  const oldStorage = globalThis.localStorage
  globalThis.localStorage = { getItem: key => key === 'token' ? 'test-token' : null }
  try {
    const ui = await renderCustomRequest(captured)
    fillRequiredFields(ui)
    const firstImage = new File(['one'], 'reference-one.png', { type: 'image/png' })
    const secondImage = new File(['two'], 'reference-two.jpg', { type: 'image/jpeg' })
    let tree = ui.render()
    ui.find(tree, node => node.type === 'input' && node.props.name === 'images').props.onChange({ target: { files: [firstImage, secondImage] } })
    assert.equal(ui.states[1]?.length, 2, `selected image files should remain in component state (state count: ${ui.states.length})`)
    tree = ui.render()
    assert.equal(ui.collect(tree, node => node.type === 'figure').length, 2)
    ui.find(tree, node => node.type === 'button' && node.props['aria-label'] === 'Xóa ảnh reference-one.png').props.onClick()
    tree = ui.render()
    assert.equal(ui.collect(tree, node => node.type === 'figure').length, 1)
    assert.equal(ui.collect(tree, node => node.type === 'img' && node.props.alt === 'reference-two.jpg').length, 1)
    await ui.find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.equal(captured.length, 1)
    assert.deepEqual(captured[0].images, [secondImage])
    assert.equal(captured[0].form.title, 'Túi len theo yêu cầu')
    assert.equal(captured[0].form.description, 'Túi màu kem, quai xanh')
  } finally {
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    delete globalThis.__customRequestHooks
    delete globalThis.__customRequestSubmit
    delete globalThis.__customRequestApi
    delete globalThis.__customRequestResize
    delete globalThis.__customRequestNavigate
    delete globalThis.__customRequestLastNavigation
  }
})

test('selected reference is resized only for AI, three mocked samples can be selected and attached', async () => {
  const captured = []
  const aiCalls = []
  const resizedFiles = []
  const options = [0, 1, 2].map(index => ({ index, image_url: `/uploads/ai-previews/mock-${index}.jpg` }))
  const oldStorage = globalThis.localStorage
  globalThis.localStorage = { getItem: key => key === 'token' ? 'test-token' : null }
  try {
    const ui = await renderCustomRequest(captured, async (url, payload) => {
      aiCalls.push({ url, payload })
      return { data: { data: { preview_id: 'owned-preview', options } } }
    }, async file => {
      resizedFiles.push(file)
      return new File(['compressed-copy'], 'ai-reference.jpg', { type: 'image/jpeg' })
    })
    fillRequiredFields(ui)
    const firstImage = new File(['original-one'], 'original-one.png', { type: 'image/png' })
    const secondImage = new File(['original-two'], 'original-two.png', { type: 'image/png' })
    let tree = ui.render()
    ui.find(tree, node => node.type === 'input' && node.props.name === 'images').props.onChange({ target: { files: [firstImage, secondImage] } })
    tree = ui.render()
    ui.collect(tree, node => node.type === 'button' && node.props.children === 'Dùng ảnh này cho AI')[0].props.onClick()
    tree = ui.render()
    await ui.find(tree, node => node.type === 'button' && node.props.children === 'Tạo 3 mẫu thiết kế').props.onClick()
    assert.equal(aiCalls.length, 1)
    assert.equal(aiCalls[0].url, '/custom-requests/ai-design-previews')
    assert.equal(aiCalls[0].payload.get('description'), 'Túi màu kem, quai xanh')
    assert.equal(aiCalls[0].payload.get('product_type'), 'Túi len')
    assert.equal(aiCalls[0].payload.get('reference').name, 'ai-reference.jpg')
    assert.equal(aiCalls[0].payload.get('reference').type, 'image/jpeg')
    assert.deepEqual(resizedFiles, [secondImage])
    tree = ui.render()
    assert.equal(ui.collect(tree, node => node.type === 'article' && String(node.props.className).includes('lnm-ai-option')).length, 3)
    ui.collect(tree, node => node.type === 'button' && node.props.children === 'Chọn mẫu')[1].props.onClick()
    tree = ui.render()
    await ui.find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.equal(captured.length, 1)
    assert.deepEqual(captured[0].images, [firstImage, secondImage], 'original references stay unchanged for the handmade request')
    assert.equal(captured[0].aiPreviewId, 'owned-preview')
    assert.equal(captured[0].aiOptionIndex, 1)
    assert.equal(captured[0].aiSelectionRequired, true)
  } finally {
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    delete globalThis.__customRequestHooks
    delete globalThis.__customRequestSubmit
    delete globalThis.__customRequestApi
    delete globalThis.__customRequestResize
    delete globalThis.__customRequestNavigate
    delete globalThis.__customRequestLastNavigation
  }
})

test('text-only generation does not upload a reference; quota failure preserves the request and can be skipped', async () => {
  const captured = []
  const aiCalls = []
  const oldStorage = globalThis.localStorage
  globalThis.localStorage = { getItem: key => key === 'token' ? 'test-token' : null }
  try {
    const ui = await renderCustomRequest(captured, async (url, payload) => {
      aiCalls.push({ url, payload })
      throw Object.assign(new Error('quota mock'), { response: { data: { code: 'AI_PROVIDER_LIMIT', message: 'Dịch vụ đang giới hạn lượt.' } } })
    })
    fillRequiredFields(ui)
    const reference = new File(['original'], 'reference.png', { type: 'image/png' })
    let tree = ui.render()
    ui.find(tree, node => node.type === 'input' && node.props.name === 'images').props.onChange({ target: { files: [reference] } })
    tree = ui.render()
    ui.find(tree, node => node.type === 'button' && node.props.children === 'Tạo mẫu từ mô tả, không dùng ảnh').props.onClick()
    tree = ui.render()
    await ui.find(tree, node => node.type === 'button' && node.props.children === 'Tạo 3 mẫu thiết kế').props.onClick()
    assert.equal(aiCalls.length, 1)
    assert.equal(aiCalls[0].payload.has('reference'), false)
    assert.match(ui.find(ui.render(), node => node.props?.role === 'alert').props.children, /đang giới hạn lượt/i)
    await ui.find(ui.render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.equal(captured.length, 1)
    assert.deepEqual(captured[0].images, [reference])
    assert.equal(captured[0].form.description, 'Túi màu kem, quai xanh')
    assert.equal(captured[0].aiPreviewId, '')
  } finally {
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    delete globalThis.__customRequestHooks
    delete globalThis.__customRequestSubmit
    delete globalThis.__customRequestApi
    delete globalThis.__customRequestResize
    delete globalThis.__customRequestNavigate
    delete globalThis.__customRequestLastNavigation
  }
})
