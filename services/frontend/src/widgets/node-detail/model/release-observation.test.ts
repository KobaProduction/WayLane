import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NodeReleaseOperation } from '@/entities/node'
import { createReleaseObservationTracker, preferNewerReleaseObservation } from './release-observation'

test('late reads of one Node are rejected without affecting a different Node', () => {
  const begin = createReleaseObservationTracker()
  const first = begin('alpha')
  const other = begin('beta')
  const latest = begin('alpha')
  assert.equal(first(), false)
  assert.equal(other(), true)
  assert.equal(latest(), true)
})

test('a late lower generation cannot replace the last known release fence', () => {
  const current: NodeReleaseOperation = {
    node_uuid: 'alpha', operation_id: null, generation: 41, action: null, image: null, previous_image: null,
    status: 'idle', phase: null, progress: null, error_code: null, updated_at: null,
  }
  assert.equal(preferNewerReleaseObservation(current, { ...current, generation: 40 }), current)
  assert.equal(preferNewerReleaseObservation(current, { ...current, generation: 42 }).generation, 42)
})
