import { $fetch } from '@/shared/api/http'

export interface XrayAssignmentTarget {
  node_uuid: string
  display_name: string
  registration_status: string
  runtime_status: string
  generation: number
  applied_generation: number
}

export function readXrayAssignments(coreId: number, signal: AbortSignal) {
  return $fetch<{ assignments: XrayAssignmentTarget[] }>(`/api/node-registry/cores/${coreId}/assignments`, { signal })
}
