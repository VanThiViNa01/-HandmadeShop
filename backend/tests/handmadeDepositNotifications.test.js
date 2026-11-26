const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function harness({ role = 'customer', intent = { id: 9, status: 'pending' }, notificationResult = true, simulation = false } = {}) {
  const calls = { lookups: [], adminEvents: [], paymentsTouched: false }
  const service = {
    enabledBy: () => true,
    schemaReady: async () => true,
    simulationMode: () => ({ selected: simulation }),
    getCustomerIntent: async (args) => { calls.lookups.push(args); return intent },
    simulateAndCreateOrder: async (args) => { calls.simulationArgs = args; return { simulated: true, replayed: false,
      intent: { id: 9, custom_request_id: '12', status: 'confirmed', confirmation_source: 'simulation' },
      order: { id: 45, payment_status: 'deposit_paid' } } },
  }
  const notifications = {
    createForUser: async () => false,
    notifyAdmins: async (event) => { calls.adminEvents.push(event); return notificationResult },
  }
  const sandbox = {
    module: { exports: {} },
    require(name) {
      if (name === '../config/database') return {}
      if (name === '../services/notificationService') return notifications
      if (name === '../services/bankTransferQrConfig') return { getPublicBankTransferQrConfig: () => ({ mode: 'live' }) }
      if (name === '../services/handmadeDepositIntentService') return { createHandmadeDepositIntentService: () => service }
      throw new Error(`Unexpected dependency: ${name}`)
    },
  }
  const filename = path.join(__dirname, '../src/controllers/handmadeDepositIntentController.js')
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox)
  const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this },
    set() { return this }, json(body) { this.body = body; return this } }
  return { calls, controller: sandbox.module.exports, res, req: { params: { id: '12' }, user: { id: 7, role } } }
}

test('customer transfer report notifies active workflow only; it never confirms payment', async () => {
  const h = harness()
  await h.controller.reportTransfer(h.req, h.res)
  assert.equal(h.res.statusCode, 200)
  assert.equal(h.res.body.data.reported, true)
  assert.equal(h.calls.lookups.length, 1)
  assert.equal(h.calls.lookups[0].requestId, '12')
  assert.equal(h.calls.lookups[0].customerId, 7)
  assert.equal(h.calls.adminEvents.length, 1)
  assert.equal(h.calls.adminEvents[0].dedupeKey, 'deposit-intent:9:transfer-reported')
  assert.match(h.calls.adminEvents[0].message, /chưa xác nhận thanh toán/i)
  assert.equal(h.calls.paymentsTouched, false)
})

test('only the customer can report a transfer', async () => {
  const h = harness({ role: 'admin' })
  await h.controller.reportTransfer(h.req, h.res)
  assert.equal(h.res.statusCode, 403)
  assert.equal(h.calls.lookups.length, 0)
  assert.equal(h.calls.adminEvents.length, 0)
})

test('a missing or non-pending customer deposit cannot trigger an admin alert', async () => {
  for (const intent of [null, { id: 9, status: 'confirmed' }]) {
    const h = harness({ intent })
    await h.controller.reportTransfer(h.req, h.res)
    assert.equal(h.res.statusCode, 409)
    assert.equal(h.calls.adminEvents.length, 0)
  }
})

test('notification storage failure does not claim the transfer report was delivered', async () => {
  const h = harness({ notificationResult: false })
  await h.controller.reportTransfer(h.req, h.res)
  assert.equal(h.res.statusCode, 503)
  assert.equal(h.res.body.code, 'NOTIFICATION_UNAVAILABLE')
})

test('demo report invokes the guarded simulation service and avoids manual-transfer notification', async () => {
  const h = harness({ simulation: true })
  await h.controller.reportTransfer(h.req, h.res)
  assert.equal(h.res.statusCode, 201)
  assert.equal(h.res.body.data.simulated, true)
  assert.equal(h.calls.simulationArgs.requestId, '12')
  assert.equal(h.calls.simulationArgs.customerId, 7)
  assert.equal(h.calls.lookups.length, 0)
  assert.equal(h.calls.adminEvents.length, 0)
})
