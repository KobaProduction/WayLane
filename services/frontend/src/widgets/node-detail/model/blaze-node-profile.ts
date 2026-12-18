import type { BlazeTarget } from '@/features/apply-core-profile'

export { isKnownBlazeImage as approvedBlazeImage } from './blaze-release-catalog'

export const PROTOCOLS = ['vless', 'vmess', 'trojan'] as const
export type Protocol = typeof PROTOCOLS[number]
export type Ports = Partial<Record<Protocol, number>>
export type Lifecycle = { configured: boolean; generation: number; applied_generation?: number | null; reported_at?: string | null; image?: string | null; action?: 'deploy' | 'stop'; status?: string; error_code?: string | null; execution_provider?: string | null; reported_version?: string | null; archive_digest?: string | null; launcher_image?: string | null }
export type Profile = { configured: boolean; revision: number; applied_revision?: number | null; generation?: number | null; reported_at?: string | null; host?: string | null; preset_id?: string | null; ports: Ports; status?: string; last_error?: string | null; source_config_id?: string | null; source_config_revision?: number | null }
export type Access = { group_id: number | null; generation: number | null; billing: boolean }
export type Usage = { epoch: string; subscription_uuid: string; uplink: string; downlink: string; observed_at: string; lease_expires_at: string | null }
export type Choices = { id: number; name: string; is_disabled: boolean }
export type Preset = { id: string; name: string }
export type SavedConfig = { id: string; name: string; revision: number; native_summary: { listener_count?: number } }
export type Action = { path: string; body: Record<string, unknown>; title: string; description: string }

export function blazePorts(draft: Record<Protocol, string>): Ports | null {
  const entries = PROTOCOLS.filter(p => draft[p].trim() !== '').map(p => [p, Number(draft[p])] as const)
  if (entries.some(([p, port]) => !/^\d+$/.test(draft[p]) || !Number.isInteger(port) || port < 1024 || port > 65535)
      || new Set(entries.map(([, port]) => port)).size !== entries.length) return null
  return Object.fromEntries(entries)
}

export function savedProfileBlock(documentSupported: boolean, profile: Pick<Profile, 'status' | 'last_error'> | null): string | null {
  if (!documentSupported) return 'updateNode'
  if (profile?.status === 'pending') return 'waitingForNode'
  if (profile?.last_error === 'profile_uncertain' || profile?.last_error === 'profile_recovery_required') return profile.last_error
  return null
}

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

export function blazeGenerationSettled(lifecycle: Lifecycle, expectedGeneration: number): boolean {
  if (lifecycle.generation !== expectedGeneration) return lifecycle.generation > expectedGeneration
  if (lifecycle.status === 'error') return true
  return lifecycle.applied_generation === expectedGeneration && (lifecycle.status === 'running' || lifecycle.status === 'stopped')
}

export function blazeQueueOutcomeUnknown(reason: unknown): boolean {
  const status = reason && typeof reason === 'object' && 'status' in reason ? reason.status : undefined
  return typeof status !== 'number' || status >= 500 || status === 408
}
