import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'
import React from 'react'
import { transformWithOxc } from 'vite'

test('adding a reference invalidates a stale AI selection before submit', async () => {
  const require = createRequire(import.meta.url)
  const states = []
  const refs = []
  let cursor = 0
  let refCursor = 0
  const submissions = []
  const oldLocalStorage = globalThis.localStorage
  const oldSessionStorage = globalThis.sessionStorage

  globalThis.localStorage = { getItem: key => key === 'token' ? 'TEST_ONLY_TOKEN' : JSON.stringify({ id: 7 }) }
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  globalThis.__customRequestHooks = {
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = initial
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useRef(initial) {
      const index = refCursor++
      return refs[index] ||= { current: initial }
    },
    useMemo: fn => fn(),
    useEffect: () => {},
  }
  globalThis.__customRequestApi = {
    async post(path) {
      assert.equal(path, '/custom-requests/ai-design-previews')
      return { data: { data: { preview_id: '8d1b6437-79ed-4871-8b7e-1c054f9c35cd', options: [{ index: 0, image_url: '/uploads/ai-previews/sample.webp' }] } } }
    },
  }
  globalThis.__customRequestSubmit = async args => {
    submissions.push(args)
    return { id: '24', request_code: 'YC000024' }
  }
  globalThis.__customRequestNavigate = () => {}
  globalThis.__customRequestIdea = { mergeIdeaSuggestions: value => value, requestHandmadeIdeaAnalysis: async () => ({}) }

  try {
    let code = await fs.readFile(new URL('../src/pages/CustomRequest.jsx', import.meta.url), 'utf8')
    code = code.replace("import './CustomRequestSimple.css'", '')
      .replace("import { useEffect, useMemo, useRef, useState } from 'react'", 'const {useEffect,useMemo,useRef,useState}=globalThis.__customRequestHooks')
      .replace("import { Link, useNavigate } from 'react-router-dom'", 'const Link=props=>React.createElement(\'a\',props);const useNavigate=()=>globalThis.__customRequestNavigate')
      .replace("import api from '../services/api'", 'const api=globalThis.__customRequestApi')
      .replace("import { submitHandmade } from '../services/handmadeSubmit'", 'const submitHandmade=globalThis.__customRequestSubmit')
      .replace("import { resizeAiTestReference } from '../utils/resizeAiTestReference'", 'const resizeAiTestReference=async file=>file')
      .replace("import { mergeIdeaSuggestions, requestHandmadeIdeaAnalysis } from '../services/handmadeIdeaSuggestions'", 'const {mergeIdeaSuggestions,requestHandmadeIdeaAnalysis}=globalThis.__customRequestIdea')
      .replace("import { getImageSrc } from '../utils/imageUrl'", 'const getImageSrc=value=>value')
      .replaceAll('import.meta.env.VITE_HANDMADE_COMBINED_ENABLED', "'false'")
      .replaceAll('import.meta.env.VITE_HANDMADE_TEST_CREATE_V2', "'false'")
    const transformed = await transformWithOxc(code, 'CustomRequest.jsx', { jsx: { runtime: 'classic' } })
    const componentUrl = `data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)};\n${transformed.code}`).toString('base64')}`
    const Component = (await import(componentUrl)).default
    const find = (node, predicate) => {
      if (!node || typeof node !== 'object') return null
      if (predicate(node)) return node
      for (const child of React.Children.toArray(node.props?.children)) {
        const found = find(child, predicate)
        if (found) return found
      }
      return null
    }
    const render = () => { cursor = 0; refCursor = 0; return Component() }

    states[0] = { product_type: 'Túi len', title: 'Túi len', description: 'Túi len màu kem', color: 'Kem', size: '20 cm', quantity: 1, expected_budget: '', desired_date: '' }
    let tree = render()
    const generate = find(tree, node => node.type === 'button' && node.props.children === 'Tạo 3 mẫu thiết kế')
    await generate.props.onClick({ preventDefault() {} })

    tree = render()
    const chooseFirst = find(tree, node => node.type === 'button' && node.props.children === 'Chọn mẫu')
    assert.ok(chooseFirst)
    chooseFirst.props.onClick()
    tree = render()
    const reference = new File(['reference'], 'reference.png', { type: 'image/png' })
    find(tree, node => node.type === 'input' && node.props.name === 'images').props.onChange({ target: { files: [reference] } })

    tree = render()
    const selectedAiButton = find(tree, node => node.type === 'button' && node.props['aria-pressed'] === true && node.props.children === 'Đã chọn')
    assert.equal(selectedAiButton, null)
    await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })

    assert.equal(submissions.length, 1)
    assert.equal(submissions[0].aiPreviewId, '')
    assert.equal(submissions[0].aiOptionIndex, undefined)
    assert.deepEqual(submissions[0].images, [reference])
  } finally {
    if (oldLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldLocalStorage
    if (oldSessionStorage === undefined) delete globalThis.sessionStorage
    else globalThis.sessionStorage = oldSessionStorage
    delete globalThis.__customRequestHooks
    delete globalThis.__customRequestApi
    delete globalThis.__customRequestSubmit
    delete globalThis.__customRequestNavigate
    delete globalThis.__customRequestIdea
  }
})
