import { releaseLabel } from './node-addresses'
import type { StandaloneCoreId } from './standalone-cores'

export type ServerAssignment = {
  node_uuid: string
  engine: StandaloneCoreId
  action: string
  generation: number
  applied_generation: number
  core_version?: string | null
  requested_version?: string | null
  retry_install?: boolean
  reinstall_required?: boolean
  switch?: { engine: StandaloneCoreId; status: string; operation_id: string }
  runtime_status: string
  reported_at: string | null
  config_id: string | null
  name: string | null
  source_config_revision?: number | null
  profile_revision: number | null
}

export function confirmedStopped(item: ServerAssignment) {
  return item.action === 'stop' && item.runtime_status === 'stopped' &&
    item.generation === item.applied_generation && !!item.reported_at && Number.isFinite(Date.parse(item.reported_at))
}

export function indexServerAssignments(rows: readonly ServerAssignment[]) {
  const index = new Map<string, ServerAssignment[]>()
  for (const source of rows) {
    const row = { ...source, core_version: releaseLabel(source.core_version), requested_version: releaseLabel(source.requested_version) }
    const current = index.get(row.node_uuid) ?? []
    current.push(row)
    index.set(row.node_uuid, current)
  }
  return index
}

export function selectedAssignments(assignments: readonly ServerAssignment[]) {
  return assignments.filter(row => !confirmedStopped(row))
}

export function countNodesByConfiguration(index: ReadonlyMap<string, readonly ServerAssignment[]>) {
  const counts = new Map<string, number>()
  for (const assignments of index.values()) {
    const ids = new Set(selectedAssignments(assignments).map(row => row.config_id))
    for (const id of ids) {
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
  }
  return counts
}

export function confirmedRunning(row?: ServerAssignment): row is ServerAssignment {
  return !!row && row.action !== 'stop' && row.runtime_status === 'running' && row.generation > 0 &&
    row.generation === row.applied_generation && !!row.reported_at && Number.isFinite(Date.parse(row.reported_at))
}

export function confirmedDisabled(row?: ServerAssignment): row is ServerAssignment {
  return !!row && row.action !== 'stop' && row.runtime_status === 'disabled' && row.generation > 0 &&
    row.generation === row.applied_generation && !!row.reported_at && Number.isFinite(Date.parse(row.reported_at))
}
