import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { groupCoreEvents } from './group-core-events'

test('only consecutive identical core messages in one second share a count', () => {
  const event = { time: '2026-12-19T23:00:00Z', level: 'error', event: 'failed' }
  const lines = [event, event, { ...event, level: 'warning' }, event, { ...event, time: '2026-12-19T23:00:01Z' }]
  assert.deepEqual(groupCoreEvents(lines).map(row => row.count), [2, 1, 1, 1])
  assert.equal('count' in event, false)
})
