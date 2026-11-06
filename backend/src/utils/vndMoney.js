'use strict'

const MAX_VND_CENTS = 999999999999n

function parseVndCents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('INVALID_MONEY')
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('INVALID_MONEY')
  let text = String(value).trim().replace(/[\s\u00a0\u202f]/g, '').replace(/[đ₫]/gi, '')
  if (!text || text.startsWith('-') || text.startsWith('+')) throw new Error('INVALID_MONEY')

  // Accept Vietnamese and English grouped input, plus an ungrouped decimal.
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(text)) {
    text = text.replace(/\./g, '').replace(',', '.')
  } else if (/^\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(text)) {
    text = text.replace(/,/g, '')
  } else if (/^\d{1,3}(?:[.,]\d{3})+$/.test(text)) {
    text = text.replace(/[.,]/g, '')
  } else if (/^\d+,\d{1,2}$/.test(text)) {
    text = text.replace(',', '.')
  } else if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
    throw new Error('INVALID_MONEY')
  }

  const [whole, fraction = ''] = text.split('.')
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (cents > MAX_VND_CENTS) throw new Error('INVALID_MONEY')
  return cents
}

function formatVndCents(cents) {
  if (typeof cents !== 'bigint' || cents < 0n || cents > MAX_VND_CENTS) throw new Error('INVALID_MONEY')
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
}

module.exports = { MAX_VND_CENTS, parseVndCents, formatVndCents }
