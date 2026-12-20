import { expect, test } from 'bun:test'
import { confirmedDisabled, confirmedRunning, indexServerAssignments, selectedAssignments, type ServerAssignment } from './server-assignments'

test('disabled cores stay installed on their own node without reporting as running', () => {
  const disabled = { node_uuid: 'one', action: 'deploy', engine: 'blazecore', runtime_status: 'disabled', core_version: '0.38',
    generation: 9, applied_generation: 9, reported_at: '2026-12-20T00:01:00Z' } as ServerAssignment
  const another = { ...disabled, engine: 'xray', node_uuid: 'two', core_version: '26.11.9' } as ServerAssignment
  const index = indexServerAssignments([disabled, another])
  const [first] = selectedAssignments(index.get('one') ?? [])
  expect(confirmedDisabled(first)).toBe(true)
  expect(confirmedRunning(first)).toBe(false)
  expect(first.core_version).toBe('0.38')
  expect(index.get('two')?.[0].core_version).toBe('26.11.9')
  expect(confirmedDisabled({ ...first, applied_generation: 8 })).toBe(false)
})
