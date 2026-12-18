import { z } from 'zod'

export type NodeSubscriptionSyncTarget = Readonly<{
  nodeUuid: string
  engine: 'xray'
  sourceCoreId: number | null
  generation: number
}>

export type NodeSubscriptionSyncPhase =
  | 'unread' | 'loading' | 'ready' | 'submitting'
  | 'queued' | 'already_current' | 'unsupported' | 'needs_refresh'
  | 'applied' | 'failed' | 'unknown_result' | 'unavailable'

const identityFields = {
  node_uuid: z.string().uuid(),
  engine: z.literal('xray'),
  source_core_id: z.number().safe().int().positive().nullable(),
}

const generation = z.number().safe().int().nonnegative()

export const syncSnapshot = z.object({
  ...identityFields,
  generation: generation.nullable(),
  applied_generation: generation.nullable(),
  status: z.enum(['ready', 'pending', 'applied', 'failed', 'unsupported', 'unavailable']),
  reason: z.string().nullish(),
})

export const syncQueuedReceipt = z.object({
  ...identityFields,
  generation: generation.positive(),
  status: z.literal('queued'),
})

type SyncSnapshot = z.infer<typeof syncSnapshot>
export type SyncQueuedReceipt = z.infer<typeof syncQueuedReceipt>

export type NodeSubscriptionSyncScene = {
  phase: NodeSubscriptionSyncPhase
  target: NodeSubscriptionSyncTarget | null
  canConfirm: boolean
}

export function subscriptionSyncScene(phase: NodeSubscriptionSyncPhase, target: NodeSubscriptionSyncTarget | null = null, canConfirm = false): NodeSubscriptionSyncScene {
  return { phase, target, canConfirm }
}

function observedSyncTarget(snapshot: SyncSnapshot): NodeSubscriptionSyncTarget | null {
  if (!snapshot.generation) return null
  return {
    nodeUuid: snapshot.node_uuid, engine: snapshot.engine, sourceCoreId: snapshot.source_core_id, generation: snapshot.generation,
  }
}

export function sameSyncScope(target: NodeSubscriptionSyncTarget | null, confirmed: NodeSubscriptionSyncTarget): boolean {
  return !!target && target.nodeUuid === confirmed.nodeUuid && target.engine === confirmed.engine
    && target.sourceCoreId === confirmed.sourceCoreId && target.generation === confirmed.generation
}

export function matchesQueuedSync(snapshot: SyncSnapshot, expected: SyncQueuedReceipt): boolean {
  return snapshot.node_uuid === expected.node_uuid && snapshot.engine === expected.engine
    && snapshot.source_core_id === expected.source_core_id && snapshot.generation === expected.generation
}

export function sceneForSyncSnapshot(snapshot: SyncSnapshot, expected: SyncQueuedReceipt | null): NodeSubscriptionSyncScene {
  const target = observedSyncTarget(snapshot)
  if (snapshot.status === 'unsupported' || snapshot.status === 'unavailable') return subscriptionSyncScene(snapshot.status)
  if (!target) return subscriptionSyncScene('unavailable')
  if (expected && !matchesQueuedSync(snapshot, expected)) return subscriptionSyncScene('needs_refresh')
  if (snapshot.status === 'pending') return subscriptionSyncScene('queued', target)
  if (snapshot.status === 'failed') return subscriptionSyncScene('failed', target)
  if (snapshot.status === 'applied') {
    if (snapshot.applied_generation !== target.generation) return subscriptionSyncScene('unavailable')
    return subscriptionSyncScene(expected ? 'applied' : 'already_current', target, true)
  }
  return subscriptionSyncScene(expected ? 'queued' : 'ready', target, !expected)
}

export function isSubscriptionSyncConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'status' in error && error.status === 409
}
