import type { NodeRegistration, NodeTelemetrySummary } from './node-registry-types'

export type PresenceUpdate = {
  nodes: NodeRegistration[]
  observations: NodeTelemetrySummary['nodes']
}

export function presenceUpdate(value: unknown, uuid?: string): PresenceUpdate {
  const update = value as PresenceUpdate
  if (!Array.isArray(update?.nodes) || !Array.isArray(update.observations) ||
    update.nodes.length !== update.observations.length) throw new Error('Invalid presence snapshot')
  update.nodes.forEach((node, index) => {
    const row = update.observations[index]
    if (!node?.node_uuid || node.node_uuid !== row?.node_uuid || typeof row.wss_fresh !== 'boolean' ||
      (uuid && uuid !== node.node_uuid)) throw new Error('Unexpected node presence')
  })
  return update
}

export function mergeNodes<T extends { node_uuid: string }>(previous: T[], incoming: T[], snapshot: boolean): T[] {
  if (snapshot) return incoming
  const changes = new Map(incoming.map(node => [node.node_uuid, node]))
  const rows = previous.map(node => {
    const change = changes.get(node.node_uuid)
    changes.delete(node.node_uuid)
    return change ?? node
  })
  return [...changes.values(), ...rows]
}
