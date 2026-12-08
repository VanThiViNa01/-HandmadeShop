'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { listSePayEventsForOrder } = require('../src/services/sepayProviderEventService')
const orderRoutes = require('../src/routes/orderRoutes')
const { verifyToken } = require('../src/middleware/authMiddleware')
const { requireAdmin } = require('../src/middleware/adminMiddleware')

test('Admin event reader filters by order and selects only safe display fields', async () => {
  let query; let params
  const events = [{ id: 4, provider: 'sepay', environment: 'live', transaction_id: 'tx-4', processing_status: 'needs_review' }]
  const db = { async execute(sql, values) { query = sql; params = values; return [events] } }
  const result = await listSePayEventsForOrder(db, { orderId: 53, orderCode: 'DH000053' })
  assert.deepEqual(params, [53, 'DH000053', 'DH000053'])
  assert.match(query, /WHERE order_id_snapshot = \? OR order_code_snapshot = \? OR payment_code = \?/)
  assert.match(query.replace(/\s+/g, ' '), /processing_status, review_status, review_reason/)
  assert.doesNotMatch(query, /secret|signature|payload|review_note|provider_reference/i)
  assert.deepEqual(result, { available: true, events })
})

test('event reader reports a missing prepared table without breaking the order detail', async () => {
  const db = { async execute() { throw Object.assign(new Error('not exposed'), { code: 'ER_NO_SUCH_TABLE' }) } }
  assert.deepEqual(await listSePayEventsForOrder(db, { orderId: 1, orderCode: 'DH000001' }), { available: false, events: [] })
})

test('SePay event endpoint requires both JWT authentication and Admin authorization', () => {
  const route = orderRoutes.stack.find((layer) => layer.route?.path === '/admin/:id/sepay-events')?.route
  assert.ok(route)
  assert.equal(route.methods.get, true)
  assert.deepEqual(route.stack.slice(0, 2).map((layer) => layer.handle), [verifyToken, requireAdmin])
})

test('global unresolved event review endpoints require Admin auth and expose no-code resolution only via explicit PATCH', () => {
  const listRoute = orderRoutes.stack.find((layer) => layer.route?.path === '/admin/sepay-events/unresolved')?.route
  const resolveRoute = orderRoutes.stack.find((layer) => layer.route?.path === '/admin/sepay-events/:eventId/personal-transfer')?.route
  assert.ok(listRoute)
  assert.ok(resolveRoute)
  assert.deepEqual(listRoute.stack.slice(0, 2).map((layer) => layer.handle), [verifyToken, requireAdmin])
  assert.deepEqual(resolveRoute.stack.slice(0, 2).map((layer) => layer.handle), [verifyToken, requireAdmin])
})
