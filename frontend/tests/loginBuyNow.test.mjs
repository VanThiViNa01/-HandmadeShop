import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { transformWithOxc } from 'vite'

const require = createRequire(import.meta.url)
const React = require('react')
let version = 0

function makeHarness(intent, from = null) {
  const hooks = { states: [], cursor: 0 }
  const navigations = []
  const calls = []
  globalThis.__loginHooks = {
    useState(initial) {
      const i = hooks.cursor++
      if (!(i in hooks.states)) hooks.states[i] = initial
      return [hooks.states[i], (next) => { hooks.states[i] = typeof next === 'function' ? next(hooks.states[i]) : next }]
    },
    useEffect(effect) { effect() },
  }
  globalThis.__loginRouter = {
    Link: 'a',
    useNavigate: () => (path, options) => navigations.push({ path, options }),
    useLocation: () => ({ state: { ...(intent ? { buyNowIntent: intent } : {}), ...(from ? { from } : {}) } }),
  }
  globalThis.__loginApi = {
    async post(path, payload) {
      calls.push({ path, payload })
      return { data: { token: 'mock-token', user: { id: 3, role: 'customer' } } }
    },
  }
  return { hooks, navigations, calls }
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

async function loadLogin() {
  let source = await fs.readFile(new URL('../src/pages/Login.jsx', import.meta.url), 'utf8')
  source = source
    .replace("import { useEffect, useState } from 'react'", 'const {useEffect,useState}=globalThis.__loginHooks')
    .replace("import { Link, useLocation, useNavigate } from 'react-router-dom'", 'const {Link,useLocation,useNavigate}=globalThis.__loginRouter')
    .replace("import api from '../services/api'", 'const api=globalThis.__loginApi')
    .replace("import './AuthBrand.css'", '')
  const transformed = await transformWithOxc(source, 'Login.jsx', { jsx: { runtime: 'classic' } })
  const reactUrl = pathToFileURL(require.resolve('react')).href
  return (await import(`data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(reactUrl)};\n${transformed.code}`).toString('base64')}#${++version}`)).default
}

test('successful login resumes the exact Buy Now checkout intent', async () => {
  const oldStorage = globalThis.localStorage
  const oldWindow = globalThis.window
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  globalThis.window = { dispatchEvent() {} }
  const intent = { product_id: 40, quantity: 3, idempotency_key: 'b8b6b8a8-1c03-4e43-8a67-3e44ec201234' }
  const harness = makeHarness(intent)
  try {
    const Login = await loadLogin()
    const render = () => { harness.hooks.cursor = 0; return Login() }
    let tree = render()
    tree = render()
    const email = find(tree, (node) => node.type === 'input' && node.props.name === 'email')
    const password = find(tree, (node) => node.type === 'input' && node.props.name === 'password')
    email.props.onChange({ target: { name: 'email', value: 'customer@example.invalid' } })
    password.props.onChange({ target: { name: 'password', value: 'mock-password' } })
    tree = render()
    const form = find(tree, (node) => node.type === 'form')
    await form.props.onSubmit({ preventDefault() {} })
    assert.equal(harness.calls.length, 1)
    assert.equal(harness.calls[0].path, '/auth/login')
    assert.deepEqual(harness.navigations.at(-1), {
      path: '/checkout', options: { replace: true, state: { buyNowIntent: intent } },
    })
  } finally {
    delete globalThis.__loginHooks
    delete globalThis.__loginRouter
    delete globalThis.__loginApi
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  }
})

test('successful customer login returns to the protected account page', async () => {
  const oldStorage = globalThis.localStorage
  const oldWindow = globalThis.window
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  globalThis.window = { dispatchEvent() {} }
  const harness = makeHarness(null, '/account')
  try {
    const Login = await loadLogin()
    const render = () => { harness.hooks.cursor = 0; return Login() }
    let tree = render()
    tree = render()
    find(tree, (node) => node.type === 'input' && node.props.name === 'email').props.onChange({ target: { name: 'email', value: 'customer@example.invalid' } })
    find(tree, (node) => node.type === 'input' && node.props.name === 'password').props.onChange({ target: { name: 'password', value: 'mock-password' } })
    tree = render()
    await find(tree, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.deepEqual(harness.navigations.at(-1), { path: '/account', options: { replace: true } })
  } finally {
    delete globalThis.__loginHooks
    delete globalThis.__loginRouter
    delete globalThis.__loginApi
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  }
})
