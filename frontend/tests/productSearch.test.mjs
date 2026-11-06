import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProductSearchUrl } from '../src/utils/productSearch.js'

test('builds a product search URL for a spaced keyword', () => {
  assert.equal(buildProductSearchUrl('hoa len'), '/products?search=hoa%20len')
})

test('encodes Vietnamese search terms and preserves their decoded value', () => {
  const url = buildProductSearchUrl('móc khóa')
  assert.equal(new URLSearchParams(url.split('?')[1]).get('search'), 'móc khóa')
})

test('blank and whitespace-only searches open the full product list', () => {
  assert.equal(buildProductSearchUrl(''), '/products')
  assert.equal(buildProductSearchUrl('   '), '/products')
})

test('trims surrounding whitespace without changing internal spacing', () => {
  assert.equal(buildProductSearchUrl('  hoa len  '), '/products?search=hoa%20len')
})
