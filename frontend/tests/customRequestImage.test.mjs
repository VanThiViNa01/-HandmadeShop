import test from 'node:test'
import assert from 'node:assert/strict'
import { isSelectedAiCustomRequestImage } from '../src/utils/customRequestImage.js'

test('recognizes the persisted AI selection filename without mistaking uploaded reference images', () => {
  const selected = '/uploads/custom-requests/ai-8d1b6437-79ed-4871-8b7e-1c054f9c35cd.webp'
  assert.equal(isSelectedAiCustomRequestImage(selected), true)
  assert.equal(isSelectedAiCustomRequestImage(`https://shop.example${selected}`), true)
  assert.equal(isSelectedAiCustomRequestImage('/uploads/custom-requests/1730000000000-1234-reference.png'), false)
  assert.equal(isSelectedAiCustomRequestImage('/uploads/custom-requests/ai-preview-8d1b6437-79ed-4871-8b7e-1c054f9c35cd-0.webp'), false)
})
