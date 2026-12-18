import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleVitePreloadError, isChunkLoadError } from './chunk-recovery'

const rejectedChunk = new Error('Failed to fetch dynamically imported module: synthetic.js')
const eventFor = (payload: unknown) =>
  Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload })

test('cancel the import error only when app recovery is actually scheduled', () => {
  const first = eventFor(rejectedChunk)
  handleVitePreloadError(first, error => isChunkLoadError(error))
  assert.equal(first.defaultPrevented, true)
  const repeated = eventFor(rejectedChunk)
  handleVitePreloadError(repeated, () => false)
  assert.equal(repeated.defaultPrevented, false)
})

test('an unrelated render or preload error remains observable', () => {
  const error = eventFor(new Error('Synthetic component failure'))
  handleVitePreloadError(error, isChunkLoadError)
  assert.equal(error.defaultPrevented, false)
})
