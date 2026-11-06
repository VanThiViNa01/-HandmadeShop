import test from 'node:test'
import assert from 'node:assert/strict'
import { File } from 'node:buffer'
import { resizeAiTestReference } from '../src/utils/resizeAiTestReference.js'

test('creates a downsized JPEG copy while leaving the original file untouched', async () => {
  const original = new File([Buffer.from('original image bytes')], 'reference.png', { type: 'image/png' })
  const originalBytes = Buffer.from(await original.arrayBuffer())
  const prior = { file: globalThis.File, bitmap: globalThis.createImageBitmap, document: globalThis.document }
  let drawArgs
  globalThis.File = File
  globalThis.createImageBitmap = async () => ({ width: 1600, height: 1200, close() {} })
  globalThis.document = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({ drawImage: (...args) => { drawArgs = args } }),
      toBlob: (callback, type) => callback(new Blob(['resized-copy'], { type })),
    }),
  }
  try {
    const resized = await resizeAiTestReference(original)
    assert.equal(resized.type, 'image/jpeg')
    assert.equal(resized.name, 'ai-reference.jpg')
    assert.ok(drawArgs[3] < 512 && drawArgs[3] > 0)
    assert.equal(drawArgs[4], 382)
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), originalBytes)
  } finally {
    globalThis.File = prior.file
    globalThis.createImageBitmap = prior.bitmap
    globalThis.document = prior.document
  }
})

test('rejects unsupported and oversized original images before canvas work', async () => {
  const prior = { file: globalThis.File, bitmap: globalThis.createImageBitmap }
  globalThis.File = File
  globalThis.createImageBitmap = async () => { assert.fail('must reject before decoding'); }
  try {
    await assert.rejects(resizeAiTestReference(new File(['x'], 'x.gif', { type: 'image/gif' })), /JPG, PNG hoặc WEBP/)
    await assert.rejects(resizeAiTestReference(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.jpg', { type: 'image/jpeg' })), /tối đa 5MB/)
  } finally {
    globalThis.File = prior.file
    globalThis.createImageBitmap = prior.bitmap
  }
})
