import { expect, test } from 'bun:test'
import type { ServerAssignment } from '@/entities/node'
import { matchesServer } from './server-search'

test('search uses server identity and active configurations only', () => {
  const node = { display_name: 'Local', reported_ipv4: '127.0.0.1', reported_ipv6: null, node_uuid: 'abc-123' }
  const active = { name: 'Shared', engine: 'blazecore', action: 'deploy' } as ServerAssignment
  const stopped = { ...active, action: 'stop', generation: 3, applied_generation: 3, runtime_status: 'stopped', reported_at: '2026-12-01T10:00Z' }
  for (const q of ['LOCAL', '  abc ', '127.0.', 'blaze', 'shared']) expect(matchesServer(node, q, [active])).toBe(true)
  expect(matchesServer(node, 'shared', [stopped])).toBe(false)
})
