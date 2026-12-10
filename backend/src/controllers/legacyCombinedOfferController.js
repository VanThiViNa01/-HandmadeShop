const fs = require('node:fs/promises')
const defaultDb = require('../config/database')
const { parseVndCents, formatVndCents } = require('../utils/vndMoney')
const { depositCents } = require('../services/paymentService')
const { createForUser, notifyAdmins } = require('../services/notificationService')

const completionLine = days => `Thời gian hoàn thành dự kiến: ${days} ngày.`
const sendError = (res, error) => res.status(error.status || 500).json({
  success: false,
  code: error.code || 'LEGACY_COMBINED_OFFER_FAILED',
  message: error.status ? error.message : 'Không thể lưu đề xuất Handmade kết hợp.',
})
const fail = (code, message, status = 409) => Object.assign(new Error(message), { code, status })

async function schemaSupport(connection) {
  const [columns] = await connection.execute(
    `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND (
       (TABLE_NAME = 'quotations' AND COLUMN_NAME IN ('design_sample_id','custom_request_id')) OR
       (TABLE_NAME = 'design_samples' AND COLUMN_NAME IN ('id','custom_request_id'))
     )`
  )
  const [foreignKeys] = await connection.execute(
    `SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'quotations'
       AND COLUMN_NAME IN ('design_sample_id', 'custom_request_id')
       AND REFERENCED_TABLE_NAME = 'design_samples'
     ORDER BY ORDINAL_POSITION`
  )
  const [indexes] = await connection.execute(
    `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND NON_UNIQUE = 0
       AND ((TABLE_NAME = 'design_samples' AND COLUMN_NAME IN ('id','custom_request_id'))
         OR (TABLE_NAME = 'quotations' AND COLUMN_NAME IN ('design_sample_id','custom_request_id')))
     ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`
  )
  const sampleFk = foreignKeys.find(row => row.COLUMN_NAME === 'design_sample_id'
    && row.REFERENCED_TABLE_NAME === 'design_samples' && row.REFERENCED_COLUMN_NAME === 'id')
  const requestFk = foreignKeys.find(row => row.COLUMN_NAME === 'custom_request_id'
    && row.REFERENCED_TABLE_NAME === 'design_samples' && row.REFERENCED_COLUMN_NAME === 'custom_request_id'
    && row.CONSTRAINT_NAME === sampleFk?.CONSTRAINT_NAME)
  const uniqueGroups = new Map()
  for (const row of indexes) {
    const key = `${row.TABLE_NAME}:${row.INDEX_NAME}`
    uniqueGroups.set(key, [...(uniqueGroups.get(key) || []), row.COLUMN_NAME])
  }
  const hasUnique = (table, columns) => [...uniqueGroups.entries()].some(([key, values]) => key.startsWith(`${table}:`)
    && values.join(',') === columns.join(','))
  const getColumn = (table, name) => columns.find(row => row.TABLE_NAME === table && row.COLUMN_NAME === name)
  const link = getColumn('quotations', 'design_sample_id')
  const columnTypesMatch = ['quotations.custom_request_id', 'design_samples.id', 'design_samples.custom_request_id']
    .every(key => {
      const [table, name] = key.split('.')
      const column = getColumn(table, name)
      return column?.COLUMN_TYPE === 'bigint(20)' && column.IS_NULLABLE === 'NO'
    })
  return link?.COLUMN_TYPE === 'bigint(20)' && link.IS_NULLABLE === 'YES'
    && columnTypesMatch && Boolean(sampleFk && requestFk)
    && hasUnique('design_samples', ['id', 'custom_request_id'])
    && hasUnique('quotations', ['design_sample_id', 'custom_request_id'])
}

function validateOffer(body) {
  let unitCents
  let shippingCents
  try { unitCents = parseVndCents(body.unit_price) } catch { throw fail('INVALID_UNIT_PRICE', 'Đơn giá không hợp lệ.', 400) }
  const quantity = Number(body.quantity)
  try { shippingCents = parseVndCents(body.shipping_fee ?? '0') } catch { throw fail('INVALID_SHIPPING_FEE', 'Phí vận chuyển không hợp lệ.', 400) }
  const days = Number(body.completion_days)
  const note = typeof body.note === 'string' ? body.note.trim() : ''
  if (unitCents <= 0n) throw fail('INVALID_UNIT_PRICE', 'Đơn giá không hợp lệ.', 400)
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) throw fail('INVALID_QUANTITY', 'Số lượng phải từ 1 đến 10.000.', 400)
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw fail('INVALID_COMPLETION_DAYS', 'Thời gian hoàn thành phải từ 1 đến 365 ngày.', 400)
  if (note.length > 2000) throw fail('INVALID_NOTE', 'Ghi chú tối đa 2.000 ký tự.', 400)
  const subtotalCents = unitCents * BigInt(quantity)
  const totalCents = subtotalCents + shippingCents
  let subtotalValue, totalValue, depositValue, unitValue, shippingValue
  try {
    unitValue = formatVndCents(unitCents)
    shippingValue = formatVndCents(shippingCents)
    subtotalValue = formatVndCents(subtotalCents)
    totalValue = formatVndCents(totalCents)
    depositValue = formatVndCents(depositCents(subtotalValue))
  } catch { throw fail('PRICE_OVERFLOW', 'Tổng báo giá vượt giới hạn.', 400) }
  return {
    unit: Number(unitValue), unitValue, quantity,
    shipping: Number(shippingValue), shippingValue,
    days, note,
    subtotal: Number(subtotalValue), subtotalValue,
    total: Number(totalValue), totalValue,
    deposit: Number(depositValue), depositValue,
  }
}

function createLegacyCombinedOfferController({ db = defaultDb, notifications = { createForUser, notifyAdmins } } = {}) {
  return {
    capability: async (req, res) => {
      try {
        const schemaReady = await schemaSupport(db)
        if (!schemaReady) return res.set('Cache-Control', 'no-store').json({ success: true, data: {
          enabled: false,
          combinedSchemaReady: schemaReady,
          code: 'LEGACY_COMBINED_SCHEMA_REQUIRED',
          message: 'Cần liên kết quotations.design_sample_id với design_samples trước khi bật gửi kết hợp.',
        } })
        const [requests] = await db.execute('SELECT id, status FROM custom_requests WHERE id = ? LIMIT 1', [req.params.id])
        if (!requests.length) throw fail('REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu Handmade.', 404)
        const editable = ['accepted', 'discussing', 'revision_requested', 'design_approved', 'quotation_adjustment_requested']
        const [quotes] = await db.execute("SELECT id FROM quotations WHERE custom_request_id = ? AND status = 'sent' LIMIT 1", [req.params.id])
        const [samples] = await db.execute("SELECT id FROM design_samples WHERE custom_request_id = ? AND status = 'pending' LIMIT 1", [req.params.id])
        const enabled = editable.includes(requests[0].status) && !quotes.length && !samples.length
        const message = enabled ? 'API có thể lưu mẫu và báo giá cùng transaction.'
          : !editable.includes(requests[0].status) ? 'Trạng thái yêu cầu hiện tại không cho phép gửi đề xuất mới.'
            : 'Đã có mẫu hoặc báo giá đang chờ khách phản hồi.'
        return res.set('Cache-Control', 'no-store').json({ success: true, data: {
          enabled,
          combinedSchemaReady: schemaReady,
          code: enabled ? null : 'LEGACY_COMBINED_NOT_READY',
          message,
        } })
      } catch (error) { return sendError(res, error) }
    },

    sendOffer: async (req, res) => {
      let connection
      let transaction = false
      try {
        if (req.user?.role !== 'admin') throw fail('FORBIDDEN', 'Chỉ admin mới được gửi đề xuất.', 403)
        const price = validateOffer(req.body || {})
        const referenceImageId = typeof req.body?.reference_image_id === 'string' ? req.body.reference_image_id.trim() : ''
        if (req.file && referenceImageId) throw fail('AMBIGUOUS_SAMPLE_SOURCE', 'Chỉ chọn một mẫu thực hiện hoặc tải một mẫu thay thế.', 400)
        if (!req.file && !/^[1-9][0-9]*$/.test(referenceImageId)) {
          throw fail('SAMPLE_IMAGE_REQUIRED', 'Hãy chọn ảnh tham khảo của yêu cầu hoặc tải mẫu thay thế.', 400)
        }
        connection = await db.getConnection()
        if (!await schemaSupport(connection)) throw fail('LEGACY_COMBINED_SCHEMA_REQUIRED', 'Database chưa có liên kết mẫu-báo giá cần thiết; không có dữ liệu nào được lưu.', 503)
        await connection.beginTransaction()
        transaction = true

        const [requests] = await connection.execute(
          'SELECT id, user_id, status FROM custom_requests WHERE id = ? LIMIT 1 FOR UPDATE', [req.params.id]
        )
        const request = requests[0]
        if (!request) throw fail('REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu Handmade.', 404)
        const editable = ['accepted', 'discussing', 'revision_requested', 'design_approved', 'quotation_adjustment_requested']
        if (!editable.includes(request.status)) throw fail('REQUEST_NOT_READY', 'Yêu cầu chưa ở trạng thái có thể gửi đề xuất.', 409)

        const [activeQuotes] = await connection.execute(
          "SELECT id FROM quotations WHERE custom_request_id = ? AND status = 'sent' FOR UPDATE", [request.id]
        )
        const [pendingSamples] = await connection.execute(
          "SELECT id FROM design_samples WHERE custom_request_id = ? AND status = 'pending' FOR UPDATE", [request.id]
        )
        if (activeQuotes.length || pendingSamples.length) throw fail('ACTIVE_OFFER_EXISTS', 'Đã có đề xuất đang chờ khách phản hồi; không tạo bản trùng.', 409)

        let imageUrl
        if (req.file) {
          imageUrl = `/uploads/design-samples/${req.file.filename}`
        } else {
          // The selected image ID is resolved under both the request lock and its
          // request_id scope. The design sample keeps an immutable URL snapshot;
          // no file is copied and another customer's attachment cannot be used.
          const [images] = await connection.execute(
            `SELECT id, image_url FROM custom_request_images
             WHERE id = ? AND custom_request_id = ? LIMIT 1 FOR UPDATE`,
            [referenceImageId, request.id]
          )
          const selectedImage = images[0]
          if (!selectedImage) throw fail('REQUEST_IMAGE_NOT_FOUND', 'Ảnh này không thuộc yêu cầu hiện tại. Hãy tải lại trang và chọn lại mẫu.', 400)
          if (typeof selectedImage.image_url !== 'string' || !/^\/uploads\/custom-requests\/[A-Za-z0-9._-]+$/.test(selectedImage.image_url)) {
            throw fail('REQUEST_IMAGE_UNAVAILABLE', 'Ảnh tham khảo hiện không thể dùng làm mẫu. Hãy tải mẫu thay thế.', 400)
          }
          imageUrl = selectedImage.image_url
        }

        const [versionRows] = await connection.execute(
          'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM design_samples WHERE custom_request_id = ?', [request.id]
        )
        const version = Number(versionRows[0].next_version)
        const [sampleResult] = await connection.execute(
          `INSERT INTO design_samples (custom_request_id, version, image_url, note, status, created_by)
           VALUES (?, ?, ?, ?, 'pending', ?)`, [request.id, version, imageUrl, price.note || null, req.user.id]
        )
        const quoteNote = [price.note, completionLine(price.days)].filter(Boolean).join('\n')
        const [quoteResult] = await connection.execute(
          `INSERT INTO quotations (custom_request_id, design_sample_id, quotation_code, unit_price, quantity,
             shipping_fee, total_amount, note, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?)`,
          [request.id, sampleResult.insertId, `TMP-${Date.now()}-${sampleResult.insertId}`, price.unitValue, price.quantity,
            price.shippingValue, price.totalValue, quoteNote, req.user.id]
        )
        const quotationCode = `BG${String(quoteResult.insertId).padStart(6, '0')}`
        await connection.execute('UPDATE quotations SET quotation_code = ? WHERE id = ?', [quotationCode, quoteResult.insertId])
        await connection.execute("UPDATE custom_requests SET status = 'waiting_design_approval' WHERE id = ?", [request.id])
        await connection.commit()
        transaction = false
        void notifications.createForUser({ userId: request.user_id, type: 'handmade_offer_sent', title: 'Shop đã gửi mẫu và báo giá',
          message: `Đề xuất ${quotationCode} đã sẵn sàng để bạn xem.`, targetUrl: `/custom-requests/${request.id}`,
          dedupeKey: `handmade-offer:${quoteResult.insertId}:sent` })
        return res.status(201).json({ success: true, data: {
          request_id: request.id,
          request_status: 'waiting_design_approval',
          sample: { id: sampleResult.insertId, version, image_url: imageUrl, note: price.note, status: 'pending' },
          quotation: { id: quoteResult.insertId, design_sample_id: sampleResult.insertId, quotation_code: quotationCode,
            unit_price: price.unit, quantity: price.quantity, subtotal: price.subtotal, shipping_fee: price.shipping,
            total_amount: price.total, deposit_amount: price.deposit, completion_days: price.days, note: quoteNote, status: 'sent' },
        } })
      } catch (error) {
        if (transaction) await connection.rollback().catch(() => {})
        if (req.file?.path) await fs.unlink(req.file.path).catch(() => {})
        return sendError(res, error)
      } finally { connection?.release() }
    },

    decideOffer: async (req, res) => {
      let connection
      let transaction = false
      try {
        if (req.user?.role !== 'customer') throw fail('FORBIDDEN', 'Chỉ khách hàng sở hữu yêu cầu mới có thể phản hồi.', 403)
        const action = req.params.action
        const reason = typeof req.body?.content === 'string' ? req.body.content.trim() : ''
        if (!['confirm', 'revision'].includes(action)) throw fail('INVALID_ACTION', 'Thao tác không hợp lệ.', 400)
        if (action === 'revision' && (!reason || reason.length > 1000)) throw fail('INVALID_REVISION', 'Nội dung chỉnh sửa phải có từ 1 đến 1.000 ký tự.', 400)
        connection = await db.getConnection()
        if (!await schemaSupport(connection)) throw fail('LEGACY_COMBINED_SCHEMA_REQUIRED', 'Database chưa hỗ trợ đề xuất kết hợp.', 503)
        await connection.beginTransaction()
        transaction = true
        const [requests] = await connection.execute(
          'SELECT id, user_id, status FROM custom_requests WHERE id = ? AND user_id = ? LIMIT 1 FOR UPDATE',
          [req.params.id, req.user.id]
        )
        const request = requests[0]
        if (!request) throw fail('REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu Handmade.', 404)
        const [offers] = await connection.execute(
          `SELECT q.id AS quotation_id, q.status AS quotation_status, q.design_sample_id,
                  s.status AS sample_status, s.version
           FROM quotations q JOIN design_samples s
             ON s.id = q.design_sample_id AND s.custom_request_id = q.custom_request_id
           WHERE q.id = ? AND q.custom_request_id = ? FOR UPDATE`, [req.params.quotationId, request.id]
        )
        const offer = offers[0]
        if (!offer) throw fail('OFFER_NOT_FOUND', 'Không tìm thấy đề xuất này.', 404)
        if (request.status !== 'waiting_design_approval' || offer.quotation_status !== 'sent' || offer.sample_status !== 'pending') {
          throw fail('OFFER_ALREADY_PROCESSED', 'Đề xuất đã được xử lý hoặc không còn hiệu lực.', 409)
        }
        if (action === 'confirm') {
          const [sampleUpdate] = await connection.execute("UPDATE design_samples SET status = 'approved' WHERE id = ? AND status = 'pending'", [offer.design_sample_id])
          if (sampleUpdate.affectedRows !== 1) throw fail('OFFER_ALREADY_PROCESSED', 'Mẫu đã được xử lý.', 409)
          const [quoteUpdate] = await connection.execute("UPDATE quotations SET status = 'confirmed', confirmed_at = NOW() WHERE id = ? AND status = 'sent'", [offer.quotation_id])
          if (quoteUpdate.affectedRows !== 1) throw fail('OFFER_ALREADY_PROCESSED', 'Báo giá đã được xử lý.', 409)
          const [requestUpdate] = await connection.execute("UPDATE custom_requests SET status = 'quotation_confirmed' WHERE id = ?", [request.id])
          if (requestUpdate.affectedRows !== 1) throw fail('REQUEST_NOT_READY', 'Không cập nhật được trạng thái yêu cầu.', 409)
        } else {
          await connection.execute('INSERT INTO design_revisions (design_sample_id, customer_id, content) VALUES (?, ?, ?)', [offer.design_sample_id, req.user.id, reason])
          const [sampleUpdate] = await connection.execute("UPDATE design_samples SET status = 'revision_requested' WHERE id = ? AND status = 'pending'", [offer.design_sample_id])
          if (sampleUpdate.affectedRows !== 1) throw fail('OFFER_ALREADY_PROCESSED', 'Mẫu đã được xử lý.', 409)
          const [quoteUpdate] = await connection.execute("UPDATE quotations SET status = 'adjustment_requested', adjustment_note = ?, adjustment_requested_at = NOW() WHERE id = ? AND status = 'sent'", [reason, offer.quotation_id])
          if (quoteUpdate.affectedRows !== 1) throw fail('OFFER_ALREADY_PROCESSED', 'Báo giá đã được xử lý.', 409)
          const [requestUpdate] = await connection.execute("UPDATE custom_requests SET status = 'quotation_adjustment_requested' WHERE id = ?", [request.id])
          if (requestUpdate.affectedRows !== 1) throw fail('REQUEST_NOT_READY', 'Không cập nhật được trạng thái yêu cầu.', 409)
        }
        await connection.commit()
        transaction = false
        if (action === 'confirm') {
          void notifications.notifyAdmins({ type: 'handmade_offer_accepted', title: 'Khách đã xác nhận mẫu và báo giá',
            message: 'Khách đã chấp nhận đề xuất handmade; chờ tạo thông tin cọc.', targetUrl: `/admin/custom-requests/${request.id}`,
            dedupeKey: `handmade-offer:${offer.quotation_id}:accepted` })
        } else {
          void notifications.notifyAdmins({ type: 'handmade_revision_requested', title: 'Khách yêu cầu chỉnh sửa mẫu',
            message: 'Khách đã yêu cầu chỉnh sửa đề xuất handmade.', targetUrl: `/admin/custom-requests/${request.id}`,
            dedupeKey: `handmade-offer:${offer.quotation_id}:revision` })
        }
        return res.json({ success: true, data: { request_status: action === 'confirm' ? 'quotation_confirmed' : 'quotation_adjustment_requested', quotation_id: offer.quotation_id, design_sample_id: offer.design_sample_id } })
      } catch (error) {
        if (transaction) await connection.rollback().catch(() => {})
        return sendError(res, error)
      } finally { connection?.release() }
    },
  }
}

module.exports = { createLegacyCombinedOfferController, schemaSupport, validateOffer }
