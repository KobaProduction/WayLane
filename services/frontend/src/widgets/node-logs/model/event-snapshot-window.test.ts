import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventPeriod, eventSnapshotRange, matchesEventPeriod } from './event-snapshot-window'

const sampled = Date.parse('2026-12-18T18:00:00Z')
const event = (timestamp: string) => ({ timestamp })

test('periods use the successful snapshot time and include only their exact bounds', () => {
  assert.equal(eventPeriod(null), 'loaded')
  assert.equal(eventPeriod('older-than-retention'), 'loaded')
  assert.equal(eventPeriod('24h'), '24h')
  assert.equal(matchesEventPeriod(event('2026-12-18T17:00:00Z'), '1h', sampled), true)
  assert.equal(matchesEventPeriod(event('2026-12-18T17:00:00'), '1h', sampled), true)
  assert.equal(matchesEventPeriod(event('2026-12-18T20:00:00+03:00'), '1h', sampled), true)
  assert.equal(matchesEventPeriod(event('2026-12-18T16:59:59.999Z'), '1h', sampled), false)
  assert.equal(matchesEventPeriod(event('2026-12-18T18:00:00.001Z'), '1h', sampled), false)
  assert.equal(matchesEventPeriod(event('2026-12-17T18:00:00Z'), '24h', sampled), true)
  assert.equal(matchesEventPeriod(event('2026-12-11T18:00:00Z'), '7d', sampled), true)
  assert.equal(matchesEventPeriod(event('invalid'), 'loaded', sampled), true)
  assert.equal(matchesEventPeriod(event('invalid'), '24h', sampled), false)
})

test('loaded range reflects the actual valid timestamps, not the filter or returned sort order', () => {
  assert.equal(eventSnapshotRange([event('invalid')]), null)
  assert.equal(eventSnapshotRange([]), null)
  assert.deepEqual(eventSnapshotRange([
    event('2026-12-18T17:42:00Z'), event('invalid'),
    event('2026-12-18T17:56:00Z'), event('2026-12-17T16:00:00Z'),
  ]), { oldest: Date.parse('2026-12-17T16:00:00Z'), newest: Date.parse('2026-12-18T17:56:00Z') })
})
