import test from 'node:test'
import assert from 'node:assert/strict'
import { getRecommendationContext, recordRecommendationInteraction, recordRecommendationSearch } from '../src/utils/recommendationContext.js'

const makeStorage = () => {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  }
}

test('recommendation context accumulates several categories without counting repeated reloads as extra events', () => {
  globalThis.localStorage = makeStorage()
  globalThis.window = { dispatchEvent() {} }
  localStorage.setItem('user', JSON.stringify({ id: 4 }))

  recordRecommendationInteraction('view', 10)
  recordRecommendationInteraction('view', 11)
  recordRecommendationInteraction('view', 12)
  recordRecommendationInteraction('view', 10)
  recordRecommendationInteraction('order', 13)

  const context = getRecommendationContext()
  assert.equal(context.interactions.length, 3)
  assert.deepEqual(new Set(context.interactions.map(({ product_id }) => product_id)), new Set([10, 11, 12]))
  assert.ok(context.interactions.every(({ behavior_type }) => behavior_type === 'view'))
})

test('search terms are deduplicated and interaction contexts are isolated per account and guest', () => {
  globalThis.localStorage = makeStorage()
  globalThis.window = { dispatchEvent() {} }
  localStorage.setItem('user', JSON.stringify({ id: 4 }))
  recordRecommendationInteraction('favorite', 21)
  recordRecommendationSearch('Hoa len')
  recordRecommendationSearch('  hoa   len  ')
  assert.equal(getRecommendationContext().interactions[0].product_id, 21)
  assert.equal(getRecommendationContext().searches.length, 1)
  assert.equal(getRecommendationContext().searches[0].search_count, 2)

  localStorage.setItem('user', JSON.stringify({ id: 9 }))
  assert.deepEqual(getRecommendationContext(), { interactions: [], searches: [] })
  recordRecommendationInteraction('cart', 31)
  assert.equal(getRecommendationContext().interactions[0].product_id, 31)

  localStorage.removeItem?.('user')
  localStorage.setItem('user', 'null')
  assert.deepEqual(getRecommendationContext(), { interactions: [], searches: [] })
})
