import type { StandaloneCoreId } from './standalone-cores'

export type ServerAssignment = {
  node_uuid: string
  engine: StandaloneCoreId
  action: string
  generation: number
  applied_generation: number
  core_version?: string | null
  runtime_status: string
  reported_at: string | null
  config_id: string | null
  name: string | null
  profile_revision: number | null
}

export function confirmedStopped(item: ServerAssignment) {
  return item.action === 'stop' && item.runtime_status === 'stopped' &&
    item.generation === item.applied_generation && !!item.reported_at && Number.isFinite(Date.parse(item.reported_at))
}

export function indexServerAssignments(rows: readonly ServerAssignment[]) {
  const index = new Map<string, ServerAssignment[]>()
  for (const row of rows) {
    const current = index.get(row.node_uuid) ?? []
    current.push(row)
    index.set(row.node_uuid, current)
  }
  return index
}

export function selectedAssignments(assignments: readonly ServerAssignment[]) {
  return assignments.filter(row => !confirmedStopped(row))
}

export function confirmedRunning(row?: ServerAssignment): row is ServerAssignment {
  return !!row && row.action !== 'stop' && row.runtime_status === 'running' && row.generation > 0 &&
    row.generation === row.applied_generation && !!row.reported_at && Number.isFinite(Date.parse(row.reported_at))
}
