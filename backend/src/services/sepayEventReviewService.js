'use strict'

const RESOLVABLE_PERSONAL_TRANSFER_REASON = 'INVALID_OR_MISSING_CODE'
const PERSONAL_TRANSFER_RESOLUTION = 'PERSONAL_TRANSFER_CONFIRMED_NO_ORDER'

async function listUnresolvedSePayEvents(db) {
  const [rows] = await db.execute(`SELECT id, environment, transaction_id, transfer_type, transfer_amount,
      payment_code, payment_id, order_id_snapshot, order_code_snapshot, payment_stage_snapshot,
      processing_status, review_status, review_reason, received_at
    FROM payment_provider_events
    WHERE provider = 'sepay'
      AND (review_status = 'open' OR processing_status = 'received'
        OR (processing_status = 'needs_review' AND review_status <> 'resolved')
        OR processing_status = 'failed')
    ORDER BY received_at ASC, id ASC LIMIT 200`)
  return rows
}

async function resolvePersonalTransfer({ db, eventId, transactionId, adminId, note }) {
  const numericEventId = Number(eventId)
  const numericAdminId = Number(adminId)
  if (!Number.isSafeInteger(numericEventId) || numericEventId < 1) throw Object.assign(new Error('INVALID_EVENT_ID'), { code: 'INVALID_EVENT_ID' })
  if (!Number.isSafeInteger(numericAdminId) || numericAdminId < 1) throw Object.assign(new Error('INVALID_ADMIN_ID'), { code: 'INVALID_ADMIN_ID' })
  if (typeof transactionId !== 'string' || !transactionId.trim() || transactionId.length > 80) throw Object.assign(new Error('INVALID_TRANSACTION_ID'), { code: 'INVALID_TRANSACTION_ID' })
  if (typeof note !== 'string' || note.trim().length < 12 || note.trim().length > 500) throw Object.assign(new Error('INVALID_REVIEW_NOTE'), { code: 'INVALID_REVIEW_NOTE' })

  const connection = await db.getConnection()
  let committed = false
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute(`SELECT id, environment, transaction_id, transfer_type, payment_code,
        processing_status, review_status, review_reason, payment_id, order_id_snapshot, order_code_snapshot
      FROM payment_provider_events
      WHERE id = ? AND provider = 'sepay'
      LIMIT 1 FOR UPDATE`, [numericEventId])
    const event = rows[0]
    const isEligible = event
      && event.environment === 'live'
      && String(event.transaction_id) === transactionId.trim()
      && event.transfer_type === 'in'
      && event.processing_status === 'needs_review'
      && event.review_status === 'open'
      && event.review_reason === RESOLVABLE_PERSONAL_TRANSFER_REASON
      && (event.payment_code == null || String(event.payment_code).trim() === '')
      && event.payment_id == null
      && event.order_id_snapshot == null
      && event.order_code_snapshot == null
    if (!isEligible) throw Object.assign(new Error('SEPAY_EVENT_NOT_ELIGIBLE_FOR_PERSONAL_RESOLUTION'), { code: 'SEPAY_EVENT_NOT_ELIGIBLE_FOR_PERSONAL_RESOLUTION' })

    const [updated] = await connection.execute(`UPDATE payment_provider_events
      SET processing_status = 'ignored', review_status = 'resolved', review_reason = ?,
          reviewed_by = ?, reviewed_at = NOW(3), review_note = ?
      WHERE id = ? AND provider = 'sepay' AND environment = 'live' AND transaction_id = ?
        AND transfer_type = 'in' AND processing_status = 'needs_review' AND review_status = 'open'
        AND review_reason = ? AND (payment_code IS NULL OR TRIM(payment_code) = '') AND payment_id IS NULL
        AND order_id_snapshot IS NULL AND order_code_snapshot IS NULL`, [
      PERSONAL_TRANSFER_RESOLUTION, numericAdminId, note.trim(), numericEventId,
      transactionId.trim(), RESOLVABLE_PERSONAL_TRANSFER_REASON,
    ])
    if (updated.affectedRows !== 1) throw Object.assign(new Error('SEPAY_EVENT_CHANGED_DURING_REVIEW'), { code: 'SEPAY_EVENT_CHANGED_DURING_REVIEW' })
    await connection.commit()
    committed = true
    return { id: numericEventId, transactionId: transactionId.trim(), status: 'ignored', reviewStatus: 'resolved', reviewReason: PERSONAL_TRANSFER_RESOLUTION }
  } catch (error) {
    if (!committed) {
      try { await connection.rollback() } catch {}
    }
    throw error
  } finally {
    connection.release()
  }
}

module.exports = { listUnresolvedSePayEvents, resolvePersonalTransfer, RESOLVABLE_PERSONAL_TRANSFER_REASON, PERSONAL_TRANSFER_RESOLUTION }
