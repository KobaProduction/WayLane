import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountEdits } from './proxy-accounts'

test('deleting a preceding account keeps the original password reference', () => {
  const edits = accountEdits([{ source: 1, user: 'second', pass: '' }])
  assert.deepEqual(JSON.parse(JSON.stringify(edits)), [{ source: 1, username: 'second' }])
})

test('incomplete, duplicate and oversized credentials cannot be staged', () => {
  const row = { user: 'user', pass: 'pass' }
  assert.equal(accountEdits([row, row]), null)
  assert.equal(accountEdits([{ ...row, pass: '' }]), null)
  assert.equal(accountEdits([{ ...row, user: 'я'.repeat(128) }]), null)
})
