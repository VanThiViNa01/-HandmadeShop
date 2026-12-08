'use strict'

const db = require('../config/database')
const { listUnresolvedSePayEvents, resolvePersonalTransfer } = require('../services/sepayEventReviewService')

async function getUnresolvedSePayEvents(req, res) {
  try {
    const events = await listUnresolvedSePayEvents(db)
    return res.json({ success: true, data: { events } })
  } catch (error) {
    console.error('List unresolved SePay events failed:', /^[A-Z0-9_]{1,64}$/.test(error?.code || '') ? error.code : 'UNCLASSIFIED')
    return res.status(500).json({ success: false, message: 'Không thể tải danh sách sự kiện SePay cần đối soát.' })
  }
}

async function markSePayEventAsPersonalTransfer(req, res) {
  if (req.body?.confirmation !== 'PERSONAL_TRANSFER_NOT_ORDER_RELATED') {
    return res.status(400).json({ success: false, code: 'EXPLICIT_CONFIRMATION_REQUIRED', message: 'Cần xác nhận giao dịch cá nhân không liên quan đến đơn hàng.' })
  }
  try {
    const result = await resolvePersonalTransfer({
      db,
      eventId: req.params.eventId,
      transactionId: req.body?.transactionId,
      adminId: req.user?.id,
      note: req.body?.note,
    })
    return res.json({ success: true, data: result })
  } catch (error) {
    const code = /^[A-Z0-9_]{1,64}$/.test(error?.code || '') ? error.code : 'SEPAY_EVENT_REVIEW_FAILED'
    const status = ['INVALID_EVENT_ID', 'INVALID_ADMIN_ID', 'INVALID_TRANSACTION_ID', 'INVALID_REVIEW_NOTE'].includes(code) ? 400
      : code === 'SEPAY_EVENT_NOT_ELIGIBLE_FOR_PERSONAL_RESOLUTION' ? 409 : 500
    if (status === 500) console.error('SePay event review failed:', code)
    return res.status(status).json({ success: false, code, message: status === 409
      ? 'Sự kiện đã thay đổi hoặc không đủ điều kiện phân loại là giao dịch cá nhân.'
      : status === 400 ? 'Thông tin xác nhận đối soát chưa hợp lệ.' : 'Không thể hoàn tất đối soát sự kiện SePay.' })
  }
}

module.exports = { getUnresolvedSePayEvents, markSePayEventAsPersonalTransfer }
