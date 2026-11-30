import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

test('home category cards continue to use API categories and preserve category navigation', async () => {
  const jsx = await fs.readFile(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8')
  assert.match(jsx, /homeCategories\.slice\(0, 6\)\.map/)
  assert.match(jsx, /className="home-category-card-modern"/)
  assert.match(jsx, /categoryId \? `\/products\?category=\$\{categoryId\}` : '\/products'/)
  assert.match(jsx, /<img src=\{image\} alt=\{category\} \/>/)
})

test('home category cards use image-led labels and responsive columns', async () => {
  const css = await fs.readFile(new URL('../src/pages/HomeCategories.css', import.meta.url), 'utf8')
  assert.match(css, /\.home-category-photo\s*\{[^}]*aspect-ratio:\s*0\.86 \/ 1/s)
  assert.match(css, /\.home-category-photo\s*\{[^}]*border-radius:\s*999px 999px 12px 12px/s)
  assert.match(css, /\.home-category-name/)
  assert.match(css, /repeat\(6, minmax\(0, 1fr\)\)/)
  assert.match(css, /max-width: 1023px/)
  assert.match(css, /repeat\(3, minmax\(0, 1fr\)\)/)
  assert.match(css, /max-width: 640px/)
  assert.match(css, /repeat\(2, minmax\(0, 1fr\)\)/)
})
