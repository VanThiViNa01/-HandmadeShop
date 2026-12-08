import test from 'node:test'
import assert from 'node:assert/strict'
import { getProductSearchScore, getProductSearchKey, tokenizeProductSearch } from './productSearch.js'

test('normalizes Vietnamese accents, đ/Đ, case, whitespace, and word order', () => {
  assert.deepEqual(tokenizeProductSearch('  HOA   len  '), ['hoa', 'len'])
  assert.deepEqual(tokenizeProductSearch('LEN hOa'), ['len', 'hoa'])
  assert.equal(getProductSearchKey('hoa len'), getProductSearchKey('LEN HOA'))
  assert.equal(getProductSearchKey('gấu len'), getProductSearchKey('GAU LEN'))
  assert.deepEqual(tokenizeProductSearch('Đồ len'), ['do', 'len'])
})

test('matches all tokens independent of order and ranks name before category before description', () => {
  const nameMatch = { id: 1, name: 'Bó hoa len', category_name: 'Quà tặng', description: '' }
  const categoryMatch = { id: 2, name: 'Quà tặng', category_name: 'Hoa len', description: '' }
  const descriptionMatch = { id: 3, name: 'Quà tặng', category_name: 'Phụ kiện', description: 'Hoa len móc thủ công' }
  const irrelevant = { id: 4, name: 'Gấu len', category_name: 'Thú bông', description: '' }

  assert.equal(getProductSearchScore(nameMatch, 'len hoa'), 200)
  assert.equal(getProductSearchScore(categoryMatch, 'hoa len'), 120)
  assert.equal(getProductSearchScore(descriptionMatch, 'hoa len'), 50)
  assert.equal(getProductSearchScore(irrelevant, 'hoa len'), 0)
})

test('supports partial token prefixes without fuzzy typo matching', () => {
  const product = { name: 'Gấu len', category_name: 'Thú bông', description: '' }
  assert.ok(getProductSearchScore(product, 'gau le') > 0)
  assert.equal(getProductSearchScore(product, 'gaoz len'), 0)
})
