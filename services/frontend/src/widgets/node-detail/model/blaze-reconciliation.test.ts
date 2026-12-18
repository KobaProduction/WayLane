import { expect, test } from 'bun:test'
import { blazeReconciliation } from './blaze-reconciliation'
import type { Lifecycle, Profile } from './blaze-node-profile'

const reported_at = '2026-03-01T04:00:00Z'
const runtime: Lifecycle = { configured: true, generation: 4, applied_generation: 4, status: 'running', reported_at }
const profile: Profile = { configured: true, generation: 4, revision: 3, applied_revision: 3, status: 'applied', reported_at, ports: {} }

test('a last report confirms only matching generations and revisions from the same lifecycle', () => {
  expect(blazeReconciliation(runtime, profile).map(row => row.state)).toEqual(['confirmed', 'confirmed'])
  expect(blazeReconciliation(runtime, { ...profile, generation: 3 })[1].state).toBe('unknown')
  expect(blazeReconciliation(runtime, { ...profile, generation: null })[1].state).toBe('unknown')
  expect(blazeReconciliation({ ...runtime, applied_generation: 3 }, profile)[1].state).toBe('unknown')
  expect(blazeReconciliation({ ...runtime, reported_at: null }, null)[0].state).toBe('unknown')
})

test('missing or zero acknowledgement sentinel is unknown, not an applied generation or revision', () => {
  const [unacknowledgedRuntime, unacknowledgedProfile] = blazeReconciliation(
    { ...runtime, status: 'pending', applied_generation: 0 },
    { ...profile, status: 'pending', applied_revision: null },
  )
  expect([unacknowledgedRuntime.applied, unacknowledgedProfile.applied]).toEqual([null, null])
  expect([unacknowledgedRuntime.state, unacknowledgedProfile.state]).toEqual(['pending', 'pending'])
})

test('known divergence and reported errors are not mislabeled as synchronized or running', () => {
  expect(blazeReconciliation({ ...runtime, applied_generation: 3 }, null)[0].state).toBe('mismatch')
  expect(blazeReconciliation({ ...runtime, applied_generation: 5 }, null)[0].state).toBe('unknown')
  expect(blazeReconciliation({ ...runtime, status: 'error' }, null)[0].state).toBe('error')
  expect(blazeReconciliation({ configured: false, generation: 0 }, null)[0].state).toBe('unconfigured')
})
