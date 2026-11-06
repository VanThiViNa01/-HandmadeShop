import test from 'node:test'
import assert from 'node:assert/strict'
import { isInternalNotificationPath } from '../src/utils/notificationLink.js'

test('notification navigation accepts same-site paths and rejects external or ambiguous targets', () => {
  assert.equal(isInternalNotificationPath('/orders/42'), true)
  assert.equal(isInternalNotificationPath('/admin/custom-requests/27?tab=offer'), true)
  assert.equal(isInternalNotificationPath('//evil.example/path'), false)
  assert.equal(isInternalNotificationPath('https://evil.example'), false)
  assert.equal(isInternalNotificationPath('/\\evil.example'), false)
  assert.equal(isInternalNotificationPath('/orders/1\n'), false)
  assert.equal(isInternalNotificationPath(null), false)
})
