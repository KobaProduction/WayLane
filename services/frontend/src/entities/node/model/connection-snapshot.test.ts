import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionEvent } from './connection-snapshot'

test('connection frames keep Xray history and BlazeCore sessions, including hidden owners', () => {
  const frame = {
    status: 'ready', at: 123, fresh: true, owners: { a: null },
    online: [{ subscription: 'a', inbound: 'example', sessions: 1 }],
    history: [{ subscription: 'a', ip: '::1', network: 'tcp', event: 'accepted', at: 122 }],
  }
  assert.deepEqual(connectionEvent.parse(frame), frame)
  assert.equal(connectionEvent.safeParse({ ...frame, online: [{ subscription: 5 }] }).success, false)
  assert.equal(connectionEvent.safeParse({ ...frame, owners: { a: {} } }).success, false)
})

test('only observed stream statuses can arrive without a snapshot', () => {
  for (const status of ['waiting', 'inactive', 'unsupported', 'denied']) {
    assert.deepEqual(connectionEvent.parse({ status }), { status })
  }
  for (const status of ['lost', 'ready', 'unexpected']) {
    assert.equal(connectionEvent.safeParse({ status }).success, false)
  }
})
