import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_AI_TEST_API, getAdminAiTestErrorMessage } from '../src/utils/adminAiTestErrors.js'

test('admin AI endpoint path matches backend mount suffix', () => {
  assert.equal(ADMIN_AI_TEST_API, '/admin/ai-image-tests')
})

test('explains an internal POST 404 and makes clear it did not reach the controller', () => {
  const message = getAdminAiTestErrorMessage({
    isAxiosError: true,
    config: { url: ADMIN_AI_TEST_API },
    response: { status: 404, data: '<!doctype html>' },
  }, 'submitting')
  assert.match(message, /API nội bộ/)
  assert.match(message, /chưa tới controller/)
  assert.match(message, /chưa có bằng chứng Cloudflare/)
})

test('distinguishes a provider error from an internal route error', () => {
  const message = getAdminAiTestErrorMessage({
    isAxiosError: true,
    response: { status: 502, data: { code: 'AI_PROVIDER_FAILED', message: 'Cloudflare không khả dụng.' } },
  }, 'submitting')
  assert.equal(message, 'Cloudflare không khả dụng.')
})

test('warns that a preview GET 404 may follow a billable inference', () => {
  const message = getAdminAiTestErrorMessage({
    isAxiosError: true,
    response: { status: 404, data: '<!doctype html>' },
  }, 'loading-images')
  assert.match(message, /có thể đã được Cloudflare xử lý/)
  assert.match(message, /không gửi lại/)
})

test('shows a safe message when the backend explicitly reports the test is disabled', () => {
  const message = getAdminAiTestErrorMessage({
    isAxiosError: true,
    response: { status: 404, data: { code: 'AI_ADMIN_TEST_DISABLED', message: 'Chế độ thử nghiệm AI đang tắt.' } },
  }, 'submitting')
  assert.equal(message, 'Chế độ thử nghiệm AI đang tắt.')
})
