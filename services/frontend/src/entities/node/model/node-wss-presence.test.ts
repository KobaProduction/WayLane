import { test } from 'node:test'
import assert from 'node:assert/strict'
import { observedWssPresence, wssObservationState, wssSnapshotExpired } from './node-wss-presence'

const records = [
  { node_uuid: 'approved', wss_fresh: true, last_seen_at: '2026-11-17T08:00:00Z' },
  { node_uuid: 'stale', wss_fresh: false, last_seen_at: null },
]

test('WSS observations report only the saved read result, never a live socket state', () => {
  assert.equal(observedWssPresence('approved', 1000, records, 1000), 'recent')
  assert.equal(observedWssPresence('stale', 1000, records, 1000), 'stale')
  assert.equal(observedWssPresence('not-listed', 1000, records), 'unknown')
  assert.equal(observedWssPresence('approved', null, records), 'unknown')
  assert.equal(observedWssPresence('approved', 1000, null), 'unknown')
  assert.equal(observedWssPresence('approved', 1000, records, 90_999), 'recent')
  assert.equal(observedWssPresence('approved', 1000, records, 91_000), 'unknown')
})

test('the telemetry row and aggregate use the same local freshness boundary', () => {
  const started = Date.parse('2026-11-17T08:00:00Z')
  assert.equal(wssSnapshotExpired(started, started + 89_999), false)
  assert.equal(wssObservationState(records[0], started, started + 89_999), 'recent')
  assert.equal(wssObservationState(records[1], started, started + 89_999), 'stale')
  assert.equal(wssSnapshotExpired(started, started + 90_000), true)
  assert.equal(wssObservationState(records[0], started, started + 90_000), 'unknown')
  assert.equal(wssObservationState(records[1], started, started + 90_000), 'unknown')
})
