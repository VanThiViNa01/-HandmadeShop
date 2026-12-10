const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createLegacyCombinedOfferController } = require('../src/controllers/legacyCombinedOfferController')

function response() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this },
    set() { return this },
    json(body) { this.body = body; return this },
  }
}

const controllerWithNotifications = (db) => createLegacyCombinedOfferController({ db, notifications: {
  createForUser: async () => false,
  notifyAdmins: async () => false,
} })

function fakeDb(options = {}) {
  const log = { begin: 0, commit: 0, rollback: 0, release: 0, inserts: 0, calls: [] }
  const connection = {
    async beginTransaction() { log.begin += 1 },
    async commit() { log.commit += 1 },
    async rollback() { log.rollback += 1 },
    release() { log.release += 1 },
    async execute(sql, params = []) {
      log.calls.push([sql, params])
      if (sql.includes('information_schema.COLUMNS')) return [options.schemaReady === false ? [] : [
        { TABLE_NAME: 'quotations', COLUMN_NAME: 'design_sample_id', COLUMN_TYPE: 'bigint(20)', IS_NULLABLE: 'YES' },
        { TABLE_NAME: 'quotations', COLUMN_NAME: 'custom_request_id', COLUMN_TYPE: 'bigint(20)', IS_NULLABLE: 'NO' },
        { TABLE_NAME: 'design_samples', COLUMN_NAME: 'id', COLUMN_TYPE: 'bigint(20)', IS_NULLABLE: 'NO' },
        { TABLE_NAME: 'design_samples', COLUMN_NAME: 'custom_request_id', COLUMN_TYPE: 'bigint(20)', IS_NULLABLE: 'NO' },
      ]]
      if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return [[
        { CONSTRAINT_NAME: 'fk_combined', COLUMN_NAME: 'design_sample_id', REFERENCED_TABLE_NAME: 'design_samples', REFERENCED_COLUMN_NAME: 'id' },
        { CONSTRAINT_NAME: 'fk_combined', COLUMN_NAME: 'custom_request_id', REFERENCED_TABLE_NAME: 'design_samples', REFERENCED_COLUMN_NAME: 'custom_request_id' },
      ]]
      if (sql.includes('information_schema.STATISTICS')) return [[
        { TABLE_NAME: 'design_samples', INDEX_NAME: 'uq_sample_scope', COLUMN_NAME: 'id' },
        { TABLE_NAME: 'design_samples', INDEX_NAME: 'uq_sample_scope', COLUMN_NAME: 'custom_request_id' },
        { TABLE_NAME: 'quotations', INDEX_NAME: 'uq_quote_sample_scope', COLUMN_NAME: 'design_sample_id' },
        { TABLE_NAME: 'quotations', INDEX_NAME: 'uq_quote_sample_scope', COLUMN_NAME: 'custom_request_id' },
      ]]
      if (sql.includes('FROM custom_requests')) {
        if (Object.hasOwn(options, 'request')) return [options.request ? [options.request] : []]
        return [[{ id: 22, user_id: 7, status: 'design_approved' }]]
      }
      if (sql.includes('FROM custom_request_images')) return [options.requestImages || [{ id: 62, image_url: '/uploads/custom-requests/customer-reference.png' }]]
      if (sql.includes('FROM quotations WHERE custom_request_id')) return [options.activeQuotes || []]
      if (sql.includes('FROM design_samples WHERE custom_request_id') && sql.includes("status = 'pending'")) return [options.pendingSamples || []]
      if (sql.includes('FROM quotations q JOIN design_samples')) return [options.offer ? [options.offer] : []]
      if (sql.includes("status = 'sent' FOR UPDATE")) return [options.activeQuotes || []]
      if (sql.includes("status = 'pending' FOR UPDATE")) return [options.pendingSamples || []]
      if (sql.includes('MAX(version)')) return [[{ next_version: 4 }]]
      if (sql.includes('INSERT INTO design_revisions')) return [{ insertId: 51, affectedRows: 1 }]
      if (sql.includes('INSERT INTO design_samples')) { log.inserts += 1; return [{ insertId: 31, affectedRows: 1 }] }
      if (sql.includes('INSERT INTO quotations')) {
        log.inserts += 1
        if (options.failQuoteInsert) throw new Error('mock quote insert failure')
        return [{ insertId: 41, affectedRows: 1 }]
      }
      if (sql.includes('UPDATE')) return [{ affectedRows: 1 }]
      throw new Error(`Unexpected SQL in test: ${sql}`)
    },
  }
  return { db: { async getConnection() { return connection }, async execute(...args) { return connection.execute(...args) } }, log }
}

test('capability exposes combinedSchemaReady when link schema is complete', async () => {
  const { db } = fakeDb()
  const res = response()
  await controllerWithNotifications(db).capability({ params: { id: '22' } }, res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.data.combinedSchemaReady, true)
  assert.equal(res.body.data.enabled, true)
})

const validRequest = () => ({ params: { id: '22' }, user: { id: 4, role: 'admin' }, body: {
  unit_price: '100000', quantity: '2', shipping_fee: '15000', completion_days: '7', note: 'Mẫu màu kem',
}, file: { filename: 'sample.png', path: null } })

test('saves sample and quotation in one transaction', async () => {
  const { db, log } = fakeDb()
  const res = response()
  await controllerWithNotifications(db).sendOffer(validRequest(), res)
  assert.equal(res.statusCode, 201, JSON.stringify(res.body))
  assert.equal(res.body.data.sample.id, 31)
  assert.equal(res.body.data.quotation.design_sample_id, 31)
  assert.equal(res.body.data.quotation.total_amount, 215000)
  assert.equal(res.body.data.quotation.deposit_amount, 100000)
  assert.equal(log.begin, 1)
  assert.equal(log.commit, 1)
  assert.equal(log.rollback, 0)
  assert.equal(log.release, 1)
})

test('does not send an offer without a design image', async () => {
  const { db, log } = fakeDb({ requestImages: [] })
  const req = validRequest()
  req.file = null
  const res = response()
  await controllerWithNotifications(db).sendOffer(req, res)
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.code, 'SAMPLE_IMAGE_REQUIRED')
  assert.equal(log.begin, 0)
  assert.equal(log.inserts, 0)
})

test('uses a reference image owned by the same request without copying a file', async () => {
  const { db, log } = fakeDb({ requestImages: [{ id: 62, image_url: '/uploads/custom-requests/customer-reference.png' }] })
  const req = validRequest()
  req.file = null
  req.body.reference_image_id = '62'
  const res = response()
  await controllerWithNotifications(db).sendOffer(req, res)
  assert.equal(res.statusCode, 201, JSON.stringify(res.body))
  const sourceLookup = log.calls.find(([sql]) => sql.includes('FROM custom_request_images'))
  assert.deepEqual(sourceLookup[1], ['62', 22])
  const sampleInsert = log.calls.find(([sql]) => sql.includes('INSERT INTO design_samples'))
  assert.equal(sampleInsert[1][2], '/uploads/custom-requests/customer-reference.png')
  assert.equal(res.body.data.sample.image_url, '/uploads/custom-requests/customer-reference.png')
  assert.equal(log.commit, 1)
})

test('rejects a reference image that does not belong to the current request', async () => {
  const { db, log } = fakeDb({ requestImages: [] })
  const req = validRequest()
  req.file = null
  req.body.reference_image_id = '999'
  const res = response()
  await controllerWithNotifications(db).sendOffer(req, res)
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.code, 'REQUEST_IMAGE_NOT_FOUND')
  assert.equal(log.rollback, 1)
  assert.equal(log.inserts, 0)
})

test('rejects unsafe stored reference URLs instead of persisting them as designs', async () => {
  const { db, log } = fakeDb({ requestImages: [{ id: 62, image_url: 'https://other.example/private.png' }] })
  const req = validRequest()
  req.file = null
  req.body.reference_image_id = '62'
  const res = response()
  await controllerWithNotifications(db).sendOffer(req, res)
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.code, 'REQUEST_IMAGE_UNAVAILABLE')
  assert.equal(log.inserts, 0)
})

test('requires exactly one source and validates reference image identifiers', async () => {
  const { db, log } = fakeDb()
  const req = validRequest()
  req.body.reference_image_id = '../62'
  const res = response()
  await controllerWithNotifications(db).sendOffer(req, res)
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.code, 'AMBIGUOUS_SAMPLE_SOURCE')
  assert.equal(log.begin, 0)

  const withoutFile = validRequest()
  withoutFile.file = null
  withoutFile.body.reference_image_id = '../62'
  const invalid = response()
  await controllerWithNotifications(db).sendOffer(withoutFile, invalid)
  assert.equal(invalid.statusCode, 400)
  assert.equal(invalid.body.code, 'SAMPLE_IMAGE_REQUIRED')
  assert.equal(log.begin, 0)
})

test('does not send an offer without valid quotation data', async () => {
  const { db, log } = fakeDb()
  const req = validRequest()
  delete req.body.unit_price
  const res = response()
  await controllerWithNotifications(db).sendOffer(req, res)
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.code, 'INVALID_UNIT_PRICE')
  assert.equal(log.begin, 0)
  assert.equal(log.inserts, 0)
})

test('rolls back all rows and removes a just-uploaded file on quote failure', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-combined-'))
  const imagePath = path.join(tempDir, 'sample.png')
  await fs.writeFile(imagePath, 'mock image')
  const { db, log } = fakeDb({ failQuoteInsert: true })
  const req = validRequest()
  req.file.path = imagePath
  const res = response()
  await controllerWithNotifications(db).sendOffer(req, res)
  assert.equal(res.statusCode, 500)
  assert.equal(log.rollback, 1)
  assert.equal(log.commit, 0)
  await assert.rejects(fs.access(imagePath))
  await fs.rm(tempDir, { recursive: true, force: true })
})

test('rejects non-admin and does not start a transaction', async () => {
  const { db, log } = fakeDb()
  const req = validRequest()
  req.user = { id: 7, role: 'customer' }
  const res = response()
  await controllerWithNotifications(db).sendOffer(req, res)
  assert.equal(res.statusCode, 403)
  assert.equal(log.begin, 0)
})

test('blocks retry/duplicate when a sent quotation already exists', async () => {
  const { db, log } = fakeDb({ activeQuotes: [{ id: 41 }] })
  const res = response()
  await controllerWithNotifications(db).sendOffer(validRequest(), res)
  assert.equal(res.statusCode, 409)
  assert.equal(res.body.code, 'ACTIVE_OFFER_EXISTS')
  assert.equal(log.commit, 0)
  assert.equal(log.inserts, 0)
})

test('reports unsupported schema without beginning a transaction', async () => {
  const { db, log } = fakeDb({ schemaReady: false })
  const res = response()
  await controllerWithNotifications(db).sendOffer(validRequest(), res)
  assert.equal(res.statusCode, 503)
  assert.equal(res.body.code, 'LEGACY_COMBINED_SCHEMA_REQUIRED')
  assert.equal(log.begin, 0)
})

test('customer confirmation is ownership-scoped and rejects another customer', async () => {
  const { db, log } = fakeDb({ request: null })
  const req = { params: { id: '22', quotationId: '41', action: 'confirm' }, user: { id: 8, role: 'customer' }, body: {} }
  const res = response()
  await controllerWithNotifications(db).decideOffer(req, res)
  assert.equal(res.statusCode, 404)
  assert.equal(res.body.code, 'REQUEST_NOT_FOUND')
  assert.equal(log.commit, 0)
})

test('customer confirmation updates sample and quotation in the same transaction', async () => {
  const { db, log } = fakeDb({
    request: { id: 22, user_id: 7, status: 'waiting_design_approval' },
    offer: { quotation_id: 41, quotation_status: 'sent', design_sample_id: 31, sample_status: 'pending', version: 4 },
  })
  const req = { params: { id: '22', quotationId: '41', action: 'confirm' }, user: { id: 7, role: 'customer' }, body: {} }
  const res = response()
  await controllerWithNotifications(db).decideOffer(req, res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.data.request_status, 'quotation_confirmed')
  assert.equal(log.begin, 1)
  assert.equal(log.commit, 1)
  assert.equal(log.rollback, 0)
  // The confirmation path changes the offer state; order creation remains a separate action.
  assert.equal(log.inserts, 0)
})

test('customer revision is saved and invalidates the current offer atomically', async () => {
  const { db, log } = fakeDb({
    request: { id: 22, user_id: 7, status: 'waiting_design_approval' },
    offer: { quotation_id: 41, quotation_status: 'sent', design_sample_id: 31, sample_status: 'pending', version: 4 },
  })
  const req = { params: { id: '22', quotationId: '41', action: 'revision' }, user: { id: 7, role: 'customer' }, body: { content: 'Xin đổi màu sang xanh nhạt.' } }
  const res = response()
  await controllerWithNotifications(db).decideOffer(req, res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.data.request_status, 'quotation_adjustment_requested')
  assert.equal(log.commit, 1)
  assert.equal(log.rollback, 0)
})
