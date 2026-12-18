import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventSourceNode } from './node-event-source'

const known = '073608d0-76ea-4dcf-b24a-457143644caf'
const listing = [{ node_uuid: known }]

test('a logs-only operator can supply an exact UUID without directory discovery', () => {
  assert.equal(eventSourceNode([], known.toUpperCase(), false), known)
  assert.equal(eventSourceNode(listing, '', false), '')
  assert.equal(eventSourceNode([], 'not-a-uuid', false), '')
  assert.equal(eventSourceNode([], '', true), '')
  assert.equal(eventSourceNode(listing, '', true), known)
  assert.equal(eventSourceNode(listing, '65e260c8-164a-43a8-88aa-df994832c59f', true), '')
})
