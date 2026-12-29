import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NodeRegistration, ServerAssignment } from '@/entities/node'
import { checkedMeasurements, latencyTargets } from './outbound-latency'

test('Probe only the online node running this exact saved configuration', () => {
  const node: NodeRegistration = {
    node_uuid: 'n', status: 'approved', display_name: 'Local', capabilities: ['core.latency.v1'],
    connection_mode: 'classic', node_version: '1', node_image: null, observed_ip: null,
    reported_ipv4: null, reported_ipv6: null, last_seen_at: null, machine_metrics: null,
  }
  const assignment: ServerAssignment = { engine: 'blazecore', generation: 22, applied_generation: 22, action: 'deploy', node_uuid: 'n', name: 'cfg',
    runtime_status: 'running', reported_at: '2026-12-26T15:00:00Z', source_config_revision: 6, profile_revision: 1, config_id: 'a' }
  const targets = (revision: number, fresh = true, overrides: Partial<ServerAssignment> = {}) => latencyTargets(
    [node], [{ node_uuid: 'n', wss_fresh: fresh, last_seen_at: null }],
    new Map([['n', [{ ...assignment, ...overrides }]]]), 'a', revision)
  assert.equal(targets(6)[0].supported, true)
  assert.equal(targets(1).length, 0)
  assert.equal(targets(6, false).length, 0)
  assert.equal(targets(6, true, { applied_generation: 21 }).length, 0)
  assert.equal(targets(6, true, { config_id: 'b' }).length, 0)
  const xray = { engine: 'xray', profile_revision: 6 } as const
  assert.equal(targets(6, true, xray)[0].supported, true)
  node.capabilities = ['xray.protobuf.binary']
  assert.equal(targets(6, true, xray)[0].supported, false)
})

test('Out-of-order and invalid measurements cannot be attributed to an exit', () => {
  const rows = [{ tag: 'direct', delay_ms: 123 }, { tag: 'other', delay_ms: null }]
  assert.deepEqual(checkedMeasurements(['direct', 'other'], rows), rows)
  assert.throws(() => checkedMeasurements(['other', 'direct'], rows))
  assert.throws(() => checkedMeasurements(['direct'], [{ tag: 'direct', delay_ms: -1 }]))
})
