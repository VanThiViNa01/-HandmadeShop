import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire, Module } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import React from 'react'
import { transformWithOxc } from 'vite'
import { submitHandmade } from '../src/services/handmadeSubmit.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const backendRequire = createRequire(path.join(projectRoot, 'backend/src/controllers/customRequestController.js'))

test('select → reference upload → submit → persistent copy → customer detail response, with mocked database and preview store', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'handmade-ai-request-'))
  const uploadRoot = path.join(tempRoot, 'uploads')
  const uploadRootPath = backendRequire.resolve('../config/uploadRoot')
  const databasePath = backendRequire.resolve('../config/database')
  const previewStorePath = backendRequire.resolve('../services/handmadeAiPreviewStore')
  const controllerPath = backendRequire.resolve('./customRequestController')
  const cachePaths = [uploadRootPath, databasePath, previewStorePath, controllerPath]
  const previousCache = new Map(cachePaths.map(id => [id, Module._cache[id]]))
  const oldLocalStorage = globalThis.localStorage
  const oldSessionStorage = globalThis.sessionStorage
  const states = []
  const refs = []
  let stateCursor = 0
  let refCursor = 0
  let controller
  let previewStore
  const dbState = { requests: new Map(), images: [], insertedRequests: 0, transactions: 0 }

  const putMockModule = (id, exports) => {
    const mocked = new Module(id)
    mocked.filename = id
    mocked.loaded = true
    mocked.exports = exports
    Module._cache[id] = mocked
  }
  const requestRow = (params, id) => ({
    id,
    request_code: `YC${String(id).padStart(6, '0')}`,
    user_id: params[1],
    product_type: params[2],
    title: params[3],
    description: params[4],
    color: params[5],
    size: params[6],
    quantity: params[7],
    expected_budget: params[8],
    desired_date: params[9],
    status: 'pending',
  })
  const fakeDb = {
    async getConnection() {
      return {
        async beginTransaction() { dbState.transactions += 1 },
        async execute(sql, params = []) {
          if (sql.trim().startsWith('INSERT INTO custom_requests')) {
            const id = 2401
            dbState.insertedRequests += 1
            dbState.requests.set(String(id), requestRow(params, id))
            return [{ insertId: id }, []]
          }
          if (sql.startsWith('UPDATE custom_requests SET request_code')) {
            const row = dbState.requests.get(String(params[1]))
            if (row) row.request_code = params[0]
          }
          return [{ affectedRows: 1 }, []]
        },
        async query(sql, params = []) {
          if (sql.startsWith('INSERT INTO custom_request_images')) dbState.images.push(...params[0].map(([custom_request_id, image_url]) => ({ id: dbState.images.length + 1, custom_request_id, image_url, created_at: new Date() })))
          return [{ affectedRows: params[0]?.length || 1 }, []]
        },
        async commit() {},
        async rollback() {},
        release() {},
      }
    },
    async execute(sql, params = []) {
      if (sql.includes('FROM information_schema.COLUMNS')) return [[], []]
      if (sql.includes('FROM custom_requests')) {
        const row = dbState.requests.get(String(params[0]))
        if (!row || (sql.includes('AND user_id = ?') && String(row.user_id) !== String(params[1]))) return [[], []]
        return [[{ ...row }], []]
      }
      if (sql.includes('FROM custom_request_images')) return [dbState.images.filter(row => String(row.custom_request_id) === String(params[0])).map(row => ({ ...row })), []]
      return [[], []]
    },
    async end() {},
  }

  try {
    putMockModule(uploadRootPath, uploadRoot)
    putMockModule(databasePath, fakeDb)
    delete Module._cache[previewStorePath]
    delete Module._cache[controllerPath]
    previewStore = backendRequire(previewStorePath)
    controller = backendRequire(controllerPath)

    const generated = await previewStore.savePreview(7, [0, 1, 2].map(seed => ({ buffer: png, ext: '.png', seed, prompt: 'Fixture crochet design' })))
    assert.equal(generated.options.length, 3)
    assert.ok(await previewStore.getOwnedOption(7, generated.id, 0))
    assert.equal(await previewStore.getOwnedOption(8, generated.id, 0), null)

    const reference = new File([png], 'reference.png', { type: 'image/png' })
    let apiRequestResponse
    globalThis.__handmadeAiIntegrationHooks = {
      useState(initial) {
        const index = stateCursor++
        if (!(index in states)) states[index] = initial
        return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }]
      },
      useRef(initial) {
        const index = refCursor++
        return refs[index] ||= { current: initial }
      },
      useMemo: fn => fn(),
      useEffect: () => {},
    }
    globalThis.localStorage = { getItem: key => key === 'token' ? 'MOCK_TOKEN' : JSON.stringify({ id: 7 }) }
    globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
    globalThis.__handmadeAiIntegrationNavigate = () => {}
    globalThis.__handmadeAiIntegrationIdeas = { mergeIdeaSuggestions: value => value, requestHandmadeIdeaAnalysis: async () => ({}) }
    globalThis.__handmadeAiIntegrationApi = {
      async get() { return { data: { data: [] } } },
      async post(url, payload) {
        if (url === '/custom-requests/ai-design-previews') return { data: { success: true, data: { preview_id: generated.id, options: generated.options } } }
        assert.equal(url, '/custom-requests')
        const body = {}
        const files = []
        for (const [key, value] of payload.entries()) {
          if (key !== 'images') { body[key] = String(value); continue }
          const filename = `reference-${files.length}.png`
          const filePath = path.join(uploadRoot, 'custom-requests', filename)
          await fs.mkdir(path.dirname(filePath), { recursive: true })
          await fs.writeFile(filePath, Buffer.from(await value.arrayBuffer()))
          files.push({ filename, path: filePath, originalname: value.name, mimetype: value.type })
        }
        assert.equal(body.ai_preview_id, generated.id)
        assert.equal(body.ai_option_index, '1')
        const resState = { status: 200, body: null }
        const res = { status(code) { resState.status = code; return this }, json(value) { resState.body = value; return value } }
        await controller.createCustomRequest({ user: { id: 7 }, body, files }, res)
        assert.equal(resState.status, 201)
        apiRequestResponse = resState.body
        return { data: resState.body }
      },
    }
    globalThis.__handmadeAiIntegrationSubmit = submitHandmade

    let source = await fs.readFile(path.join(projectRoot, 'frontend/src/pages/CustomRequest.jsx'), 'utf8')
    source = source.replace("import './CustomRequestSimple.css'", '')
      .replace("import { useEffect, useMemo, useRef, useState } from 'react'", 'const {useEffect,useMemo,useRef,useState}=globalThis.__handmadeAiIntegrationHooks')
      .replace("import { Link, useNavigate } from 'react-router-dom'", 'const Link=props=>React.createElement(\'a\',props);const useNavigate=()=>globalThis.__handmadeAiIntegrationNavigate')
      .replace("import api from '../services/api'", 'const api=globalThis.__handmadeAiIntegrationApi')
      .replace("import { submitHandmade } from '../services/handmadeSubmit'", 'const submitHandmade=globalThis.__handmadeAiIntegrationSubmit')
      .replace("import { mergeIdeaSuggestions, requestHandmadeIdeaAnalysis } from '../services/handmadeIdeaSuggestions'", 'const {mergeIdeaSuggestions,requestHandmadeIdeaAnalysis}=globalThis.__handmadeAiIntegrationIdeas')
      .replace("import { getImageSrc } from '../utils/imageUrl'", 'const getImageSrc=value=>value')
      .replaceAll('import.meta.env.VITE_HANDMADE_COMBINED_ENABLED', "'false'")
      .replaceAll('import.meta.env.VITE_HANDMADE_TEST_CREATE_V2', "'false'")
    const transformed = await transformWithOxc(source, 'CustomRequest.jsx', { jsx: { runtime: 'classic' } })
    const componentUrl = `data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve('react')).href)};\n${transformed.code}`).toString('base64')}`
    const CustomRequest = (await import(componentUrl)).default
    const find = (node, predicate) => {
      if (!node || typeof node !== 'object') return null
      if (predicate(node)) return node
      for (const child of React.Children.toArray(node.props?.children)) {
        const found = find(child, predicate)
        if (found) return found
      }
      return null
    }
    const render = () => { stateCursor = 0; refCursor = 0; return CustomRequest() }

    states[0] = { product_type: 'Túi len', title: 'Túi fixture', description: 'Túi len màu kem', color: 'Kem', size: '20 cm', quantity: 1, expected_budget: '', desired_date: '' }
    let tree = render()
    await find(tree, node => node.type === 'button' && node.props.children === 'Tạo tối đa 3 mẫu AI').props.onClick({ preventDefault() {} })
    tree = render()
    assert.equal(states[11], generated.id)
    assert.equal(states[10]?.length, 3)
    const collect = (node, predicate, matches = []) => {
      if (!node || typeof node !== 'object') return matches
      if (predicate(node)) matches.push(node)
      for (const child of React.Children.toArray(node.props?.children)) collect(child, predicate, matches)
      return matches
    }
    const optionCards = collect(tree, node => node.type === 'article' && String(node.props.className).includes('lnm-ai-option'))
    assert.equal(optionCards.length, 3)
    const secondOptionButton = collect(optionCards[1], node => node.type === 'button' && node.props.children === 'Chọn mẫu này')[0]
    secondOptionButton.props.onClick()
    tree = render()
    find(tree, node => node.type === 'input' && node.props.name === 'images').props.onChange({ target: { files: [reference] } })
    tree = render()
    assert.ok(find(tree, node => node.type === 'button' && node.props['aria-pressed'] === true && node.props.children === 'Đã chọn mẫu này'))
    await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })

    assert.equal(apiRequestResponse?.success, true)
    assert.equal(dbState.insertedRequests, 1)
    assert.equal(dbState.images.length, 2)
    const referenceRow = dbState.images.find(row => row.image_url.endsWith('reference-0.png'))
    const aiRow = dbState.images.find(row => /\/ai-[0-9a-f-]{36}\.png$/i.test(row.image_url))
    assert.ok(referenceRow)
    assert.ok(aiRow)
    assert.equal(referenceRow.custom_request_id, aiRow.custom_request_id)
    assert.equal(referenceRow.custom_request_id, 2401)

    const persistedAiPath = path.join(uploadRoot, 'custom-requests', path.basename(aiRow.image_url))
    assert.deepEqual(await fs.readFile(persistedAiPath), png)
    assert.equal((await fs.readdir(path.join(uploadRoot, 'ai-previews'))).length, 0)
    assert.equal(await previewStore.getOwnedOption(7, generated.id, 1), null)
    assert.ok(await fs.stat(persistedAiPath))

    let detailBody
    const detailRes = { status() { return this }, json(value) { detailBody = value; return value } }
    await controller.getMyCustomRequestDetail({ params: { id: '2401' }, user: { id: 7 } }, detailRes)
    assert.equal(detailBody.success, true)
    assert.deepEqual(detailBody.data.images.map(image => image.image_url), [referenceRow.image_url, aiRow.image_url])
    let adminDetailBody
    const adminDetailRes = { status() { return this }, json(value) { adminDetailBody = value; return value } }
    await controller.getAdminCustomRequestDetail({ params: { id: '2401' } }, adminDetailRes)
    assert.equal(adminDetailBody.success, true)
    assert.deepEqual(adminDetailBody.data.images.map(image => image.image_url), [referenceRow.image_url, aiRow.image_url])
    assert.match(adminDetailBody.data.images[1].image_url, /\/ai-[0-9a-f-]{36}\.png$/i)

    const otherOwnerPreview = await previewStore.savePreview(8, [{ buffer: png, ext: '.png', seed: 8, prompt: 'Fixture' }])
    const wrongOwnerResponse = { status: 200, body: null }
    await controller.createCustomRequest({ user: { id: 7 }, body: { ...validBody(), ai_preview_id: otherOwnerPreview.id, ai_option_index: '0' }, files: [] }, { status(code) { wrongOwnerResponse.status = code; return this }, json(value) { wrongOwnerResponse.body = value; return value } })
    assert.equal(wrongOwnerResponse.status, 400)
    assert.equal(wrongOwnerResponse.body.code, 'AI_PREVIEW_EXPIRED')
    assert.equal(dbState.insertedRequests, 1)

    const expiredPreview = await previewStore.savePreview(7, [{ buffer: png, ext: '.png', seed: 9, prompt: 'Fixture' }])
    assert.equal(await previewStore.getOwnedOption(7, expiredPreview.id, 0, Date.now() + previewStore.TTL_MS), null)
    const expiredResponse = { status: 200, body: null }
    await controller.createCustomRequest({ user: { id: 7 }, body: { ...validBody(), ai_preview_id: expiredPreview.id, ai_option_index: '0' }, files: [] }, { status(code) { expiredResponse.status = code; return this }, json(value) { expiredResponse.body = value; return value } })
    assert.equal(expiredResponse.status, 400)
    assert.equal(expiredResponse.body.code, 'AI_PREVIEW_EXPIRED')
    assert.equal(dbState.insertedRequests, 1)
  } finally {
    if (oldLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldLocalStorage
    if (oldSessionStorage === undefined) delete globalThis.sessionStorage
    else globalThis.sessionStorage = oldSessionStorage
    for (const key of ['__handmadeAiIntegrationHooks', '__handmadeAiIntegrationNavigate', '__handmadeAiIntegrationIdeas', '__handmadeAiIntegrationApi', '__handmadeAiIntegrationSubmit']) delete globalThis[key]
    for (const id of cachePaths) {
      if (previousCache.get(id)) Module._cache[id] = previousCache.get(id)
      else delete Module._cache[id]
    }
    await fs.rm(tempRoot, { recursive: true, force: true })
  }
})

function validBody() {
  return { product_type: 'Túi len', title: 'Túi fixture', description: 'Túi len màu kem', color: 'Kem', size: '20 cm', quantity: '1', expected_budget: '', desired_date: '' }
}
