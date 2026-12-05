'use strict'

const ADMIN_EVENT_LIMIT = 20

async function listSePayEventsForOrder(db, { orderId, orderCode }) {
  try {
    const [rows] = await db.execute(`SELECT id, provider, environment, transaction_id,
      transfer_type, transfer_amount, payment_code, payment_stage_snapshot, processing_status, review_status,
      review_reason, received_at, processed_at
      FROM payment_provider_events
      WHERE order_id_snapshot = ? OR order_code_snapshot = ? OR payment_code = ?
      ORDER BY received_at DESC, id DESC LIMIT ${ADMIN_EVENT_LIMIT}`, [orderId, orderCode, orderCode])
    return { available: true, events: rows }
  } catch (error) {
    if (['ER_NO_SUCH_TABLE', 'ER_BAD_TABLE_ERROR'].includes(error?.code)) {
      return { available: false, events: [] }
    }
    throw error
  }
}

module.exports = { ADMIN_EVENT_LIMIT, listSePayEventsForOrder }
