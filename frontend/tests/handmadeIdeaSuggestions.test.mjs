import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeIdeaSuggestions, normalizeIdeaSuggestions, requestHandmadeIdeaAnalysis } from '../src/services/handmadeIdeaSuggestions.js'

const suggestions = { product_type: 'Túi len', title: 'Túi len kem', description: 'idea', color: 'kem', size: '20 cm', quantity: 2, expected_budget: null, desired_date: null }

test('normalizes only allowed fields and rejects malformed data', () => {
  assert.deepEqual(normalizeIdeaSuggestions(suggestions), suggestions)
  assert.throws(() => normalizeIdeaSuggestions({ ...suggestions, note: 'extra' }))
  assert.throws(() => normalizeIdeaSuggestions({ ...suggestions, desired_date: '2026-02-30' }))
  assert.throws(() => normalizeIdeaSuggestions({ ...suggestions, product_type: 'không rõ' }))
})

test('merges supported suggestions without overwriting touched or changed fields', () => {
  const baseline = { product_type: 'Túi len', title: '', description: '', color: '', size: '', quantity: 1, expected_budget: '', desired_date: '' }
  const current = { ...baseline, title: 'Tên do khách nhập trong lúc chờ', color: 'xanh' }
  const result = mergeIdeaSuggestions(current, suggestions, new Set(['color']), baseline)
  assert.equal(result.title, current.title)
  assert.equal(result.color, 'xanh')
  assert.equal(result.size, '20 cm')
  assert.equal(result.quantity, '2')
  assert.equal(result.expected_budget, '')
})

test('analysis calls only the read-only analysis endpoint and validates response', async () => {
  const calls = []
  const api = { post: async (...args) => { calls.push(args); return { data: { success: true, data: suggestions } } } }
  assert.deepEqual(await requestHandmadeIdeaAnalysis(api, 'idea'), suggestions)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '/custom-requests/ai/analyze-idea')
  assert.deepEqual(calls[0][1], { idea: 'idea' })
  api.post = async () => ({ data: { success: false } })
  await assert.rejects(requestHandmadeIdeaAnalysis(api, 'idea'))
})
