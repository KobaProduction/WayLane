import { expect, test } from 'bun:test'
import { countNodesByConfiguration, indexServerAssignments, type ServerAssignment } from './server-assignments'

function slot(node_uuid: string, config_id: string | null, changes: Partial<ServerAssignment> = {}): ServerAssignment {
  return {
    node_uuid, config_id, engine: 'xray', action: 'deploy', generation: 1, applied_generation: 1,
    runtime_status: 'running', reported_at: '2026-01-01T00:00:00Z', name: 'Shared', profile_revision: 1, ...changes,
  }
}

test('portable profiles count distinct nodes, including disabled cores that retain their binding', () => {
  const index = indexServerAssignments([
    slot('first', 'portable'), slot('first', 'portable', { engine: 'blazecore' }),
    slot('second', 'portable', { runtime_status: 'disabled' }), slot('third', '17'),
    slot('fourth', '17', { action: 'stop', runtime_status: 'stopped' }), slot('fifth', null),
  ])
  expect([...countNodesByConfiguration(index)]).toEqual([['portable', 2], ['17', 1]])
})
