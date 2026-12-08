import test from 'node:test'
import assert from 'node:assert/strict'
import { getRecommendationContext, recordRecommendationSearch } from './recommendationContext.js'

const createStorage = () => {
  const values = new Map()
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  }
}

test('records only explicit searches, merges accent/order variants, caps count, and isolates users', () => {
  const previousStorage = globalThis.localStorage
  const previousWindow = globalThis.window
  globalThis.localStorage = createStorage()
  globalThis.window = { dispatchEvent() {} }
  try {
    recordRecommendationSearch('hoa len', { notify: false })
    assert.equal(getRecommendationContext().searches.length, 1)

    recordRecommendationSearch('LEN HOA', { notify: false })
    recordRecommendationSearch('Hoa   LEN', { notify: false })
    for (let i = 0; i < 5; i += 1) recordRecommendationSearch('hoa len', { notify: false })
    const guestSearches = getRecommendationContext().searches
    assert.equal(guestSearches.length, 1)
    assert.equal(guestSearches[0].search_count, 5)

    globalThis.localStorage.setItem('user', JSON.stringify({ id: 10 }))
    assert.equal(getRecommendationContext().searches.length, 0)
    recordRecommendationSearch('gấu len', { notify: false })
    recordRecommendationSearch('gau len', { notify: false })
    assert.equal(getRecommendationContext().searches.length, 1)
    assert.equal(getRecommendationContext().searches[0].search_count, 2)

    globalThis.localStorage.setItem('user', JSON.stringify({ id: 11 }))
    assert.equal(getRecommendationContext().searches.length, 0)
    globalThis.localStorage.removeItem('user')
    assert.equal(getRecommendationContext().searches[0].search_count, 5)

    globalThis.localStorage.setItem('len-nha-minh:recommendations:guest:searches', JSON.stringify([
      { query: 'hoa len', search_count: 2, event_at: new Date().toISOString() },
      { query: 'len hoa', search_count: 3, event_at: new Date().toISOString() },
    ]))
    assert.equal(getRecommendationContext().searches.length, 1)
    assert.equal(getRecommendationContext().searches[0].search_count, 5)
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
