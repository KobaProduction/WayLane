import type { NodeRegistration } from '@/entities/node'
import { planAssignment, type AssignmentPlan } from '@/features/apply-core-profile'
import { $fetch } from '@/shared/api/http'
import { blazeTargetBlock, type Lifecycle, type Profile, type SavedConfig, type BlazePlanTargets } from './blaze-node-profile'

export type UnresolvedNodeAssignment = { url: string; item: AssignmentPlan }

class BlazePlanBlocked extends Error {}

export async function buildBlazePreview(node: NodeRegistration, lifecycle: Lifecycle, profile: Profile, config: SavedConfig) {
  const url = '/api/core-configurations/blazecore/' + encodeURIComponent(config.id)
  const target = { node_uuid: node.node_uuid, display_name: node.display_name, generation: lifecycle.generation, profile_revision: profile.revision }
  const available = await $fetch<BlazePlanTargets>(url + '/assignments', { retry: 0, timeout: 10000 })
  const blocked = blazeTargetBlock(available, target)
  if (blocked) throw new BlazePlanBlocked(blocked)
  const item = await planAssignment(url, config.revision, target)
  return { url, config, item }
}
