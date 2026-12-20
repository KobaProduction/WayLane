import { assignmentRequest, type BlazeAssignment, type BlazeTarget } from '@/features/apply-core-profile'

export type XrayAssignment = {
  node_uuid: string
  display_name: string
  source_revision: number | null
  runtime_status: string
  ready: boolean
}

export type XrayInventory = {
  config_id: string
  revision: number
  compatible: boolean
  nodes: XrayAssignment[]
}

export function xrayAssignmentLink(item: XrayAssignment, inventory: XrayInventory, revision: number) {
  if (!item.ready || !inventory.compatible || inventory.revision !== revision) return null
  const params = new URLSearchParams({ config: inventory.config_id, revision: String(revision) })
  return '/nodes/registry/' + encodeURIComponent(item.node_uuid) + '?' + params
}

export interface AssignmentSnapshot {
  xray?: XrayInventory | null
  items?: BlazeAssignment[]
  targets?: BlazeTarget[]
  blocked?: Array<BlazeTarget & { reason: string }>
}

function xrayNodes(xray: XrayInventory | null | undefined, revision: number) {
  const nodes = xray?.nodes ?? []
  return {
    assignedXray: nodes.filter(node => node.source_revision !== null),
    availableXray: nodes.filter(node => node.source_revision === null && xray && xrayAssignmentLink(node, xray, revision)),
  }
}

// A catalogue listing is informative until the same container generation and
// active profile revision are observed. Older read-only responses have no targets.
export function assignmentCatalog(snapshot: AssignmentSnapshot, revision: number) {
  const assignments = snapshot.items ?? []
  const targets = snapshot.targets ?? []
  const blocked = snapshot.blocked ?? []
  const byId = new Map(targets.map(target => [target.node_uuid, target]))
  const assigned = new Set(assignments.map(item => item.node_uuid))
  const matchesTarget = (item: BlazeAssignment) => {
    const target = byId.get(item.node_uuid)
    return target !== undefined &&
      Number.isSafeInteger(item.generation) && item.generation > 0 &&
      Number.isSafeInteger(item.profile_revision) && item.profile_revision >= 0 &&
      target.generation === item.generation && target.profile_revision === item.profile_revision
  }
  return {
    assignments, targets, blocked, matchesTarget, ...xrayNodes(snapshot.xray, revision),
    availableTargets: targets.filter(target => !assigned.has(target.node_uuid)),
    eligible: assignments.filter(item => matchesTarget(item) && assignmentRequest(item, revision)),
  }
}
