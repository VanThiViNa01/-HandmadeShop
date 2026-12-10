const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const money = require('../src/utils/vndMoney')

function harness({ status = 'pending', updateAffected = 1 } = {}) {
  const calls = []
  const currentRequest = { id: 32, status, order_id: status === 'converted_to_order' ? 77 : null }
  const conn = {
    async beginTransaction() { calls.push(['begin']) },
    async commit() { calls.push(['commit']) },
    async rollback() { calls.push(['rollback']) },
    release() {},
    async execute(sql, params) {
      calls.push([sql, params])
      if (sql.includes('SELECT cr.id, cr.status, o.id AS order_id')) return [[currentRequest]]
      if (sql.includes("UPDATE custom_requests") && sql.includes("status = 'rejected'")) {
        return [{ affectedRows: updateAffected }]
      }
      if (sql.includes('UPDATE quotations')) return [{ affectedRows: 1 }]
      return [[]]
    },
  }
  const db = {
    getConnection: async () => conn,
    async execute(sql, params) {
      calls.push([sql, params])
      if (sql.includes('SELECT cr.id, cr.request_code, cr.user_id')) return [[{
        id: 32, request_code: 'YC000032', user_id: 4, status: 'rejected', title: 'Gấu len',
        product_type: 'Thú len', description: 'Gấu len màu kem', color: 'Kem', size: 'Nhỏ', quantity: 1,
        expected_budget: null, desired_date: null, admin_note: null, cancel_reason: null,
        cancelled_at: null, cancelled_by: null, reject_reason: 'Không phù hợp', rejected_at: new Date(),
        rejected_by: 9, created_at: new Date(), updated_at: new Date(), customer_name: 'Khách',
        customer_email: 'customer@example.test', customer_phone: '0900000000',
      }]]
      if (sql.includes('information_schema.COLUMNS')) return [[]]
      return [[]]
    },
  }
  const source = fs.readFileSync(path.join(__dirname, '../src/controllers/customRequestController.js'), 'utf8')
  const sandbox = {
    module: { exports: {} },
    require(name) {
      if (name === '../config/database') return db
      if (name === '../utils/vndMoney') return money
      if (name === '../config/uploadRoot') return path.join(__dirname, '../uploads')
      if (name === '../services/handmadeAiPreviewStore') return {}
      if (name === '../services/notificationService') return { createForUser: async () => {}, notifyAdmins: async () => {} }
      return require(name)
    },
    console,
    process: { env: {} },
    __dirname: path.join(__dirname, '../src/controllers'),
  }
  vm.runInNewContext(source, sandbox, { filename: 'customRequestController.js' })
  const req = { params: { id: 32 }, user: { id: 9, role: 'admin' }, body: { reason: 'Không phù hợp' } }
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(body) { this.body = body; return this } }
  return { controller: sandbox.module.exports, req, res, calls }
}

test('admin reject endpoint accepts a pending request with a reason', async () => {
  const h = harness({ status: 'pending' })
  await h.controller.rejectAdminCustomRequest(h.req, h.res)
  assert.equal(h.res.statusCode, 200)
  assert.equal(h.res.body.success, true)
  assert.ok(h.calls.some(([sql]) => sql.includes('FOR UPDATE')))
  assert.ok(h.calls.some(([sql]) => sql.includes("WHERE id = ? AND status = 'pending'")))
  assert.ok(h.calls.some(([entry]) => entry === 'commit'))
})

test('admin reject endpoint refuses a request already accepted without writing', async () => {
  const h = harness({ status: 'accepted' })
  await h.controller.rejectAdminCustomRequest(h.req, h.res)
  assert.equal(h.res.statusCode, 409)
  assert.match(h.res.body.message, /đang chờ tiếp nhận/i)
  assert.equal(h.calls.some(([sql]) => typeof sql === 'string' && sql.includes("status = 'rejected'")), false)
  assert.ok(h.calls.some(([entry]) => entry === 'rollback'))
})

test('admin reject endpoint refuses a concurrent state change after locking', async () => {
  const h = harness({ status: 'pending', updateAffected: 0 })
  await h.controller.rejectAdminCustomRequest(h.req, h.res)
  assert.equal(h.res.statusCode, 409)
  assert.equal(h.calls.some(([sql]) => typeof sql === 'string' && sql.includes('UPDATE quotations')), false)
  assert.ok(h.calls.some(([entry]) => entry === 'rollback'))
})
