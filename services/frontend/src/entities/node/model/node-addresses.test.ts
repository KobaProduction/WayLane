import { expect, test } from 'bun:test'
import type { NodeRegistration } from './node-registry-types'
import { indexServerAssignments, type ServerAssignment } from './server-assignments'
import { nodeAddresses, releaseLabel } from './node-addresses'

test('private interfaces stay distinct from public egress and reverse proxy', () => {
  const node = { observed_ip: '10.0.0.1', reported_ipv4: '1.1.1.1', reported_ipv6: null,
    machine_metrics: { internal_ips: ['192.168.65.3', 'fd00::3', '192.168.65.3'] } } as NodeRegistration
  expect(nodeAddresses(node)).toEqual({ external: ['1.1.1.1'], internal: ['192.168.65.3', 'fd00::3'] })
})

test('release labels never expose digest, git hash, or image name', () => {
  for (const hidden of ['git-43f94c23', 'sha256:0123456789ab', 'waylane-node-seed:bootstrap']) expect(releaseLabel(hidden)).toBeNull()
  for (const tag of ['0.1.0-dev.20261219.2', '26.11.9', '0.38']) expect(releaseLabel(tag)).toBe(tag)
})

test('configuration and version tabs receive only confirmed version labels from the assignment index', () => {
  const row = { node_uuid: 'one', engine: 'xray', core_version: '26.11.9' } as ServerAssignment
  const stale = { ...row, node_uuid: 'two', core_version: 'sha256:' + 'c'.repeat(64) }
  const index = indexServerAssignments([row, stale])
  expect(index.get('one')?.[0].core_version).toBe(row.core_version)
  expect(index.get('two')?.[0].core_version).toBeNull()
})
