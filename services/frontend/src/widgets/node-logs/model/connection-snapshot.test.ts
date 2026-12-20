import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ConnectionSnapshot as Snapshot } from '@/entities/node'
import { connectionRows, subscriptionCount } from './connection-snapshot'

test('online counts subscriptions once across addresses and inbounds, history stays separate', () => {
  const snapshot: Snapshot = {
    status: 'ready', at: 1, fresh: true, owners: { a: 'Alice', b: null },
    online: [{ subscription: 'a', ip: '192.0.2.1' }, { subscription: 'a', ip: '::1' }, { subscription: 'b', inbound: 'Demo', sessions: 3 }],
    history: [{ subscription: 'c', event: 'offline' }],
  }
  assert.equal(subscriptionCount(connectionRows(snapshot, false, '')), 2)
  assert.equal(connectionRows(snapshot, false, ' ALICE ').length, 2)
  assert.equal(connectionRows(snapshot, false, '192.0.2').length, 1)
  assert.equal(connectionRows(snapshot, false, 'demo')[0].sessions, 3)
  assert.deepEqual(connectionRows(snapshot, true, ''), snapshot.history)
  assert.deepEqual(connectionRows({ ...snapshot, online: null }, false, ''), [])
})
