import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rejectsCurrentApiSession } from './http'

test('only rejection of the current bearer from the API expires the session', () => {
  assert.equal(rejectsCurrentApiSession(401, 'Bearer synthetic-current', 'synthetic-current'), true)
  assert.equal(rejectsCurrentApiSession(403, 'Bearer synthetic-current', 'synthetic-current'), false)
  assert.equal(rejectsCurrentApiSession(401, 'Bearer synthetic-previous', 'synthetic-current'), false)
  assert.equal(rejectsCurrentApiSession(401, null, null), false)
  assert.equal(rejectsCurrentApiSession(401, 'Bearer synthetic-previous', null), false)
})
