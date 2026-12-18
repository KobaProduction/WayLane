import assert from 'node:assert/strict'
import { test } from 'node:test'
import { presetResourceState } from './preset-resource-state'

test('failed capabilities must not be interpreted as a known empty supported set', () => {
  assert.equal(presetResourceState({ isError: true, isPending: false }), 'unavailable')
  assert.equal(presetResourceState({ isError: false, isPending: true }), 'loading')
  assert.equal(presetResourceState({ isError: false, isPending: false }), 'ready')
})
