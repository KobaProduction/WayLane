export type BlazeTarget = {
  node_uuid: string
  display_name: string
  generation: number
  profile_revision: number
  rollback_revision?: number | null
  restore?: boolean
}

export type BlazeAssignment = BlazeTarget & {
  source_config_revision: number
  applied_revision: number
  last_error?: string | null
  native_generation?: string | null
  status: string
}

export function assignmentRequest(item: BlazeAssignment | BlazeTarget, revision: number) {
  if (!Number.isSafeInteger(item.generation) || item.generation < 1 ||
      !Number.isSafeInteger(item.profile_revision) || item.profile_revision < 0 ||
      !Number.isSafeInteger(revision) || revision < 1) return null
  if (item.restore && (!Number.isSafeInteger(item.rollback_revision) || (item.rollback_revision ?? 0) < 1)) return null
  if ('status' in item && (item.status === 'pending' || item.last_error === 'profile_uncertain' ||
      item.last_error === 'profile_recovery_required')) return null
  if (!item.restore && 'source_config_revision' in item && item.source_config_revision === revision && item.status === 'applied') return null
  return {
    node_uuid: item.node_uuid,
    expected_generation: item.generation,
    expected_profile_revision: item.profile_revision,
    expected_config_revision: revision,
  }
}
