import { confirmedRunning, type NodeRegistration, type NodeWssObservation, type ServerAssignment } from '@/entities/node'

export type Measurement = { tag: string; delay_ms: number | null }

export function latencyTargets(nodes: NodeRegistration[], observations: readonly NodeWssObservation[],
  assignments: ReadonlyMap<string, ServerAssignment[]>, configId: string, revision?: number) {
  const online = new Set(observations.filter(item => item.wss_fresh).map(item => item.node_uuid))
  return nodes.flatMap(node => {
    if (node.status !== 'approved' || !online.has(node.node_uuid)) return []
    return (assignments.get(node.node_uuid) ?? []).filter(row => {
      const current = row.engine === 'xray' ? row.profile_revision : row.source_config_revision
      return row.config_id === configId && confirmedRunning(row) && !row.switch && (revision == null || revision === current)
    }).map(row => ({
      value: [node.node_uuid, row.engine, row.generation, row.profile_revision].join(':'),
      label: node.display_name + ' · ' + (row.engine === 'xray' ? 'Xray' : 'BlazeCore'),
      supported: node.capabilities.includes('core.latency.v1'), row,
    }))
  })
}

export function checkedMeasurements(tags: string[], rows: Measurement[]) {
  if (!Array.isArray(rows) || rows.length !== tags.length || !rows.every((row, i) =>
    row?.tag === tags[i] && (row.delay_ms === null ||
      (Number.isInteger(row.delay_ms) && row.delay_ms > 0 && row.delay_ms <= 60000)))) {
    throw new Error('Invalid latency measurements')
  }
  return rows
}
