import type { BlazeTarget } from '@/features/apply-core-profile'

export type Lifecycle = { generation: number; applied_generation?: number | null; status?: string }
export type Profile = { revision: number }
export type SavedConfig = { id: string; name: string; revision: number }

export function blazeDocumentTransport(capabilities: readonly string[]): boolean {
  return ['blazecore.native-config', 'blazecore.document.v1', 'blazecore.swap.v1'].every(capability => capabilities.includes(capability))
}

export type BlazePlanTargets = {
  targets?: BlazeTarget[]
  blocked?: Array<BlazeTarget & { reason: string }>
}

const targetBlockReasons = new Set([
  'updateNode', 'legacyProfile', 'staleNode', 'unsupportedRuntime', 'runtimeRecovery', 'uncertain', 'applyRevisionQueued',
])

export function blazeTargetBlock(snapshot: BlazePlanTargets, expected: BlazeTarget): string | null {
  const block = snapshot.blocked?.find(item => item.node_uuid === expected.node_uuid)
  if (block) return targetBlockReasons.has(block.reason) ? block.reason : 'nodeUnavailable'
  if (!snapshot.targets) return 'legacySavedDocument'
  const target = snapshot.targets.find(item => item.node_uuid === expected.node_uuid)
  if (!target) return 'nodeUnavailable'
  if (target.generation !== expected.generation || target.profile_revision !== expected.profile_revision) return 'staleNode'
  return null
}
