import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanPayload } from './clean-payload'

test('host payload keeps explicit zero, false, header reset and ordered lists', () => {
  const sample = { priority: 0, security: { allowinsecure: false }, header: '', list: ['b', 'a'], empty: { nested: '', list: [] } }
  assert.deepEqual(cleanPayload(sample), { priority: 0, security: { allowinsecure: false }, header: '', list: ['b', 'a'] })
  assert.deepEqual(sample.empty, { nested: '', list: [] })
})
