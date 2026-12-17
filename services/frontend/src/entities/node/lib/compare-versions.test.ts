import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareVersions } from './compare-versions'

test('node and core releases compare numerical parts, with optional prefix and padding', () => {
  assert.equal(compareVersions(' v1.2 ', '1.2.0'), 0)
  assert.equal(compareVersions('1.10.0', 'v1.9'), 1)
  assert.equal(compareVersions('v1.9.9', '1.10'), -1)
})
