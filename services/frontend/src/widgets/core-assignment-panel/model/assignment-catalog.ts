import { assignmentRequest, type BlazeAssignment, type BlazeTarget } from '@/features/apply-core-profile'

export interface AssignmentSnapshot {
  items?: BlazeAssignment[]
  targets?: BlazeTarget[]
  blocked?: Array<BlazeTarget & { reason: string }>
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
    assignments, targets, blocked, matchesTarget,
    availableTargets: targets.filter(target => !assigned.has(target.node_uuid)),
    eligible: assignments.filter(item => matchesTarget(item) && assignmentRequest(item, revision)),
  }
}
