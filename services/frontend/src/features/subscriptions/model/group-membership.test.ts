import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { groupMembershipChange } from './group-membership'

const item = { uuid: 'subscription-a', managed: false, edit_version: 'loaded', group_ids: [3, 5] }

test('a group-side change retains every other membership and uses the reviewed revision', () => {
  assert.deepEqual(groupMembershipChange(item, item.uuid, 7, true), { expected_version: 'loaded', group_ids: [3, 5, 7] })
  assert.deepEqual(groupMembershipChange(item, item.uuid, 3, false), { expected_version: 'loaded', group_ids: [5] })
})

test('the last group can be detached and assigned again', () => {
  const change = groupMembershipChange({ ...item, group_ids: [3] }, item.uuid, 3, false)
  assert.deepEqual(change, { expected_version: 'loaded', group_ids: [] })
  assert.deepEqual(groupMembershipChange({ ...item, group_ids: [] }, item.uuid, 3, true)?.group_ids, [3])
})

test('there is no write for a stale selection, missing grant, other identity, or managed subscription', () => {
  assert.equal(groupMembershipChange(item, item.uuid, 3, true), null)
  assert.equal(groupMembershipChange(item, item.uuid, 7, false), null)
  assert.equal(groupMembershipChange(item, 'other', 7, true), null)
  for (const other of [{ ...item, managed: true }, { ...item, edit_version: null }]) {
    assert.equal(groupMembershipChange(other, item.uuid, 3, false), null)
  }
})
