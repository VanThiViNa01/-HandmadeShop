import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { startBuyNow } from '../src/utils/buyNow.js'

const withBrowserStorage = async (token, run) => {
  const previous = {
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    window: globalThis.window,
  }
  const values = new Map()
  globalThis.localStorage = {
    getItem: (key) => key === 'token' ? token : null,
  }
  globalThis.sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
  globalThis.window = { crypto: { randomUUID: () => 'buy-now-test-key-1234567890' } }

  try {
    await run(values)
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
}

test('homepage Buy Now stores a one-item intent and goes directly to checkout without touching cart', async () => {
  await withBrowserStorage('test-token', (storage) => {
    const navigations = []
    const intent = startBuyNow(27, 1, (path, options) => navigations.push({ path, options }))

    assert.equal(intent.product_id, 27)
    assert.equal(intent.quantity, 1)
    assert.match(intent.idempotency_key, /^[A-Za-z0-9_-]{20,80}$/)
    assert.equal(JSON.parse(storage.get('buyNowIntent')).idempotency_key, intent.idempotency_key)
    assert.equal(navigations.length, 1)
    assert.equal(navigations[0].path, '/checkout')
    assert.deepEqual(navigations[0].options.state.buyNowIntent, intent)
    assert.equal([...storage.keys()].some((key) => key.toLowerCase().includes('cart')), false)
  })
})

test('homepage Buy Now preserves the exact intent through login when unauthenticated', async () => {
  await withBrowserStorage(null, (storage) => {
    const navigations = []
    const intent = startBuyNow(31, 1, (path, options) => navigations.push({ path, options }))

    assert.equal(navigations[0].path, '/login')
    assert.deepEqual(navigations[0].options.state.buyNowIntent, intent)
    assert.deepEqual(JSON.parse(storage.get('buyNowIntent')), intent)
  })
})

test('homepage uses shared Buy Now intent while Add to Cart remains a separate operation', async () => {
  const home = await fs.readFile(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8')
  const detail = await fs.readFile(new URL('../src/pages/ProductDetail.jsx', import.meta.url), 'utf8')

  assert.match(home, /import \{ startBuyNow \} from '\.\.\/utils\/buyNow'/)
  assert.match(home, /startBuyNow\(product\.id, 1, navigate\)/)
  assert.match(home, /onClick=\{\(\) => handleBuyNow\(product\)\}[\s\S]*?Mua ngay/)
  assert.doesNotMatch(home, /handleAddToCart\(product,\s*true\)/)
  assert.match(home, /await api\.post\('\/cart\/items'/)
  const buyNowHandler = home.match(/const handleBuyNow = \(product\) => \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.match(buyNowHandler, /startBuyNow\(product\.id, 1, navigate\)/)
  assert.doesNotMatch(buyNowHandler, /api\.post|cartChanged|navigate\('\/cart'\)/)
  assert.match(detail, /startBuyNow\(product\.id, safeQuantity, navigate\)/)
})
