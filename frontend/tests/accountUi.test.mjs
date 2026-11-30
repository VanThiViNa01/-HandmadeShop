import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { transformWithOxc } from 'vite'

const require = createRequire(import.meta.url)
const React = require('react')
let moduleVersion = 0

function setupHooks() {
  const hooks = { states: [], effects: [], refs: [], stateCursor: 0, effectCursor: 0, refCursor: 0 }
  globalThis.__accountHooks = {
    useState(initial) {
      const index = hooks.stateCursor++
      if (!(index in hooks.states)) hooks.states[index] = initial
      return [hooks.states[index], (next) => { hooks.states[index] = typeof next === 'function' ? next(hooks.states[index]) : next }]
    },
    useEffect(effect, deps) {
      const index = hooks.effectCursor++
      const previous = hooks.effects[index]
      const changed = !previous || !deps || deps.some((value, i) => value !== previous.deps?.[i])
      if (changed) {
        previous?.cleanup?.()
        hooks.effects[index] = { deps, cleanup: effect() }
      }
    },
    useRef(initial) {
      const index = hooks.refCursor++
      if (!hooks.refs[index]) hooks.refs[index] = { current: initial }
      return hooks.refs[index]
    },
  }
  return hooks
}

function findAll(node, predicate, matches = []) {
  if (!node || typeof node !== 'object') return matches
  if (predicate(node)) matches.push(node)
  for (const child of React.Children.toArray(node.props?.children)) findAll(child, predicate, matches)
  return matches
}

async function importComponent(file, replacements) {
  let source = await fs.readFile(new URL(file, import.meta.url), 'utf8')
  for (const [from, to] of replacements) source = source.replace(from, to)
  const transformed = await transformWithOxc(source, file.split('/').at(-1), { jsx: { runtime: 'classic' } })
  const reactUrl = pathToFileURL(require.resolve('react')).href
  return (await import(`data:text/javascript;base64,${Buffer.from(`import React from ${JSON.stringify(reactUrl)};\n${transformed.code}`).toString('base64')}#${++moduleVersion}`)).default
}

function render(Component, hooks, props = {}) {
  hooks.stateCursor = 0
  hooks.effectCursor = 0
  hooks.refCursor = 0
  return Component(props)
}

function cleanup(...keys) { for (const key of keys) delete globalThis[key] }

test('account page protects unauthenticated access and returns through login', async () => {
  const previousStorage = globalThis.localStorage
  const hooks = setupHooks()
  const calls = []
  globalThis.localStorage = { getItem: () => null }
  globalThis.__accountApi = { get: async (path) => { calls.push(path); return { data: {} } } }
  globalThis.__accountRouter = { Link: 'a', Navigate: 'navigate', useSearchParams: () => [new URLSearchParams()] }

  try {
    const Page = await importComponent('../src/pages/Account.jsx', [
      ["import { useEffect, useRef, useState } from 'react'", 'const {useEffect,useRef,useState}=globalThis.__accountHooks'],
      ["import { Link, Navigate, useSearchParams } from 'react-router-dom'", 'const {Link,Navigate,useSearchParams}=globalThis.__accountRouter'],
      ["import api from '../services/api'", 'const api=globalThis.__accountApi'],
      ["import AddressBook from './AccountAddressBook'", 'const AddressBook=()=>null'],
      ["import LoyaltyDashboard from '../components/LoyaltyDashboard'", 'const LoyaltyDashboard=()=>null'],
      ["import './Account.css'", ''],
    ])
    const tree = render(Page, hooks)
    const redirect = findAll(tree, (node) => node.type === 'navigate')[0]
    assert.equal(redirect.props.to, '/login')
    assert.deepEqual(redirect.props.state, { from: '/account' })
    assert.deepEqual(calls, [])
  } finally {
    cleanup('__accountHooks', '__accountApi', '__accountRouter')
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
})

test('account page loads only the authenticated profile and links to existing customer areas', async () => {
  const previousStorage = globalThis.localStorage
  const hooks = setupHooks()
  const calls = []
  globalThis.localStorage = { getItem: (key) => key === 'token' ? 'mock-token' : null, setItem() {} }
  globalThis.__accountApi = { get: async (path) => { calls.push(path); return { data: { user: { id: 8, role: 'customer', full_name: 'Vi Na', email: 'vi@example.test', phone: '0900000000' } } } } }
  globalThis.__accountRouter = { Link: 'a', Navigate: 'navigate', useSearchParams: () => [new URLSearchParams()] }
  globalThis.window = { dispatchEvent() {} }
  globalThis.Event ||= class Event { constructor(type) { this.type = type } }

  try {
    const Page = await importComponent('../src/pages/Account.jsx', [
      ["import { useEffect, useRef, useState } from 'react'", 'const {useEffect,useRef,useState}=globalThis.__accountHooks'],
      ["import { Link, Navigate, useSearchParams } from 'react-router-dom'", 'const {Link,Navigate,useSearchParams}=globalThis.__accountRouter'],
      ["import api from '../services/api'", 'const api=globalThis.__accountApi'],
      ["import AddressBook from './AccountAddressBook'", 'const AddressBook=()=>null'],
      ["import LoyaltyDashboard from '../components/LoyaltyDashboard'", 'const LoyaltyDashboard=()=>null'],
      ["import './Account.css'", ''],
    ])
    render(Page, hooks)
    await new Promise((resolve) => setImmediate(resolve))
    const tree = render(Page, hooks)
    const details = findAll(tree, (node) => node.type === 'dd').map((node) => node.props.children)
    const links = findAll(tree, (node) => node.type === 'a').map((node) => node.props.to)
    assert.deepEqual(calls, ['/auth/me'])
    assert.deepEqual(details, ['Vi Na', 'vi@example.test', '0900000000'])
    for (const path of ['/orders', '/my-custom-requests', '/favorites']) assert(links.includes(path))
    assert.equal(findAll(tree, (node) => node.type === 'input' || node.type === 'form').length, 0)
  } finally {
    cleanup('__accountHooks', '__accountApi', '__accountRouter', 'window')
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
})

test('account profile saves allowed fields, merges cached user and notifies Header without reload', async () => {
  const previousStorage = globalThis.localStorage
  const hooks = setupHooks()
  const saved = { id: 8, role: 'customer', email: 'vi@example.test', full_name: 'Vi Na', phone: '0900000000', keepThisField: 'preserved' }
  const storage = new Map([['token', 'mock-token'], ['user', JSON.stringify(saved)]])
  const calls = []
  const events = []
  globalThis.localStorage = { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) }
  globalThis.__accountApi = {
    get: async (path) => { calls.push(['GET', path]); return { data: { user: { id: 8, role: 'customer', full_name: 'Vi Na', email: 'vi@example.test', phone: '0900000000' } } } },
    patch: async (path, body) => { calls.push(['PATCH', path, body]); return { data: { success: true, message: 'Đã cập nhật hồ sơ cá nhân.', user: { id: 8, role: 'customer', full_name: body.full_name.trim(), email: 'vi@example.test', phone: body.phone } } } },
  }
  globalThis.__accountRouter = { Link: 'a', Navigate: 'navigate', useSearchParams: () => [new URLSearchParams()] }
  globalThis.window = { dispatchEvent: (event) => events.push(event.type) }
  globalThis.Event ||= class Event { constructor(type) { this.type = type } }

  try {
    const Page = await importComponent('../src/pages/Account.jsx', [
      ["import { useEffect, useRef, useState } from 'react'", 'const {useEffect,useRef,useState}=globalThis.__accountHooks'],
      ["import { Link, Navigate, useSearchParams } from 'react-router-dom'", 'const {Link,Navigate,useSearchParams}=globalThis.__accountRouter'],
      ["import api from '../services/api'", 'const api=globalThis.__accountApi'],
      ["import AddressBook from './AccountAddressBook'", 'const AddressBook=()=>null'],
      ["import LoyaltyDashboard from '../components/LoyaltyDashboard'", 'const LoyaltyDashboard=()=>null'],
      ["import './Account.css'", ''],
    ])
    render(Page, hooks)
    await new Promise((resolve) => setImmediate(resolve))
    let tree = render(Page, hooks)
    findAll(tree, (node) => node.type === 'button' && node.props.children === 'Chỉnh sửa hồ sơ')[0].props.onClick()
    tree = render(Page, hooks)
    const nameInput = findAll(tree, (node) => node.type === 'input' && node.props.name === 'full_name')[0]
    const phoneInput = findAll(tree, (node) => node.type === 'input' && node.props.name === 'phone')[0]
    nameInput.props.onChange({ target: { name: 'full_name', value: '  Tên mới  ' } })
    phoneInput.props.onChange({ target: { name: 'phone', value: '0912345678' } })
    tree = render(Page, hooks)
    const form = findAll(tree, (node) => node.type === 'form' && node.props.className === 'account-profile-form')[0]
    await form.props.onSubmit({ preventDefault() {} })
    tree = render(Page, hooks)

    assert.deepEqual(calls[1], ['PATCH', '/auth/me', { full_name: '  Tên mới  ', phone: '0912345678' }])
    assert.deepEqual(findAll(tree, (node) => node.type === 'dd').map((node) => node.props.children), ['Tên mới', 'vi@example.test', '0912345678'])
    assert.deepEqual(events, ['authChanged'])
    const persisted = JSON.parse(storage.get('user'))
    assert.equal(persisted.role, 'customer')
    assert.equal(persisted.keepThisField, 'preserved')
    assert.equal(storage.get('token'), 'mock-token')
    assert(findAll(tree, (node) => node.props.role === 'status' && node.props.children === 'Đã cập nhật hồ sơ cá nhân.').length)
  } finally {
    cleanup('__accountHooks', '__accountApi', '__accountRouter', 'window')
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
})

test('cancel restores original values and API failure leaves profile unchanged', async () => {
  const previousStorage = globalThis.localStorage
  const hooks = setupHooks()
  const profile = { id: 8, role: 'customer', full_name: 'Vi Na', email: 'vi@example.test', phone: '0900000000' }
  const storage = new Map([['token', 'mock-token'], ['user', JSON.stringify(profile)]])
  let patchCalls = 0
  globalThis.localStorage = { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) }
  globalThis.__accountApi = {
    get: async () => ({ data: { user: profile } }),
    patch: async () => { patchCalls += 1; throw { response: { status: 400, data: { fields: { phone: 'Số điện thoại không hợp lệ.' } } } } },
  }
  globalThis.__accountRouter = { Link: 'a', Navigate: 'navigate', useSearchParams: () => [new URLSearchParams()] }
  globalThis.window = { dispatchEvent() {} }

  try {
    const Page = await importComponent('../src/pages/Account.jsx', [
      ["import { useEffect, useRef, useState } from 'react'", 'const {useEffect,useRef,useState}=globalThis.__accountHooks'],
      ["import { Link, Navigate, useSearchParams } from 'react-router-dom'", 'const {Link,Navigate,useSearchParams}=globalThis.__accountRouter'],
      ["import api from '../services/api'", 'const api=globalThis.__accountApi'],
      ["import AddressBook from './AccountAddressBook'", 'const AddressBook=()=>null'],
      ["import LoyaltyDashboard from '../components/LoyaltyDashboard'", 'const LoyaltyDashboard=()=>null'],
      ["import './Account.css'", ''],
    ])
    render(Page, hooks)
    await new Promise((resolve) => setImmediate(resolve))
    let tree = render(Page, hooks)
    findAll(tree, (node) => node.type === 'button' && node.props.children === 'Chỉnh sửa hồ sơ')[0].props.onClick()
    tree = render(Page, hooks)
    findAll(tree, (node) => node.type === 'input' && node.props.name === 'full_name')[0].props.onChange({ target: { name: 'full_name', value: 'Tên chưa lưu' } })
    tree = render(Page, hooks)
    findAll(tree, (node) => node.type === 'button' && node.props.children === 'Hủy')[0].props.onClick()
    tree = render(Page, hooks)
    assert.equal(findAll(tree, (node) => node.type === 'dd')[0].props.children, 'Vi Na')
    assert.equal(patchCalls, 0)

    findAll(tree, (node) => node.type === 'button' && node.props.children === 'Chỉnh sửa hồ sơ')[0].props.onClick()
    tree = render(Page, hooks)
    const form = findAll(tree, (node) => node.type === 'form' && node.props.className === 'account-profile-form')[0]
    await form.props.onSubmit({ preventDefault() {} })
    tree = render(Page, hooks)
    assert.equal(patchCalls, 1)
    assert.equal(findAll(tree, (node) => node.type === 'input' && node.props.name === 'full_name')[0].props.value, 'Vi Na')
    assert(findAll(tree, (node) => node.props.id === 'account-phone-error' && node.props.children === 'Số điện thoại không hợp lệ.').length)
    assert.equal(JSON.parse(storage.get('user')).full_name, 'Vi Na')
  } finally {
    cleanup('__accountHooks', '__accountApi', '__accountRouter', 'window')
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
})

test('account menu closes on outside click and Escape and exposes keyboard-operable destinations', async () => {
  const hooks = setupHooks()
  const listeners = new Map()
  globalThis.document = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
  }
  globalThis.__accountRouter = { Link: 'a' }

  try {
    const Menu = await importComponent('../src/components/AccountMenu.jsx', [
      ["import { useEffect, useRef, useState } from 'react'", 'const {useEffect,useRef,useState}=globalThis.__accountHooks'],
      ["import { Link } from 'react-router-dom'", 'const {Link}=globalThis.__accountRouter'],
      ["import './AccountMenu.css'", ''],
    ])
    let logoutCalls = 0
    const props = { user: { full_name: 'Vi Na' }, onLogout() { logoutCalls += 1 } }
    let tree = render(Menu, hooks, props)
    const trigger = findAll(tree, (node) => node.type === 'button' && node.props['aria-haspopup'] === 'menu')[0]
    assert.equal(trigger.props['aria-expanded'], false)
    trigger.props.onClick()
    tree = render(Menu, hooks, props)
    const menu = findAll(tree, (node) => node.props.role === 'menu')[0]
    assert(menu)
    assert.deepEqual(findAll(tree, (node) => node.props.role === 'menuitem').map((node) => node.props.to).filter(Boolean), ['/account', '/orders', '/my-custom-requests', '/favorites'])
    let prevented = false
    let focused = false
    menu.props.onKeyDown({ key: 'ArrowDown', currentTarget: { querySelectorAll: () => [{ focus: () => { focused = true } }] }, preventDefault: () => { prevented = true } })
    assert.equal(prevented, true)
    assert.equal(focused, true)
    listeners.get('pointerdown')({ target: 'outside' })
    tree = render(Menu, hooks, props)
    assert.equal(findAll(tree, (node) => node.props.role === 'menu').length, 0)

    const reopened = findAll(tree, (node) => node.type === 'button' && node.props['aria-haspopup'] === 'menu')[0]
    reopened.props.onClick()
    render(Menu, hooks, props)
    listeners.get('keydown')({ key: 'Escape' })
    tree = render(Menu, hooks, props)
    assert.equal(findAll(tree, (node) => node.props.role === 'menu').length, 0)
    findAll(tree, (node) => node.type === 'button' && node.props['aria-haspopup'] === 'menu')[0].props.onClick()
    tree = render(Menu, hooks, props)
    findAll(tree, (node) => node.type === 'button' && node.props.role === 'menuitem')[0].props.onClick()
    assert.equal(logoutCalls, 1)
  } finally {
    cleanup('__accountHooks', '__accountRouter', 'document')
  }
})
