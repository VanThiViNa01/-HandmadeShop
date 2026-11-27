import test from 'node:test'
import assert from 'node:assert/strict'
import { notifyOrderPlaced } from './recommendationEvents.js'

test('successful order placement emits a recommendation refresh event without product/customer data', () => {
  const previousWindow = globalThis.window
  const events = []
  const storage = new Map()
  globalThis.window = {
    dispatchEvent(event) { events.push(event.type) },
    localStorage: { setItem(key, value) { storage.set(key, value) } },
  }

  try {
    notifyOrderPlaced()
    assert.deepEqual(events, ['orderPlaced'])
    assert.match(storage.get('recommendationsOrderPlacedAt'), /^\d+$/)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
