import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { queueSubscriptionSync, readSubscriptionSync } from '../api/node-subscription-sync-api'
import {
  isSubscriptionSyncConflict, matchesQueuedSync, sameSyncScope, sceneForSyncSnapshot, subscriptionSyncScene,
  type NodeSubscriptionSyncScene, type NodeSubscriptionSyncTarget, type SyncQueuedReceipt,
} from './node-subscription-sync'

type SyncNotice = 'needs_refresh' | 'unknown_result'

function useSyncRequestOwnership() {
  const epoch = useRef(0)
  const submitting = useRef(false)
  const receipt = useRef<SyncQueuedReceipt | null>(null)
  return useMemo(() => ({ epoch, submitting, receipt }), [])
}

type RequestOwnership = ReturnType<typeof useSyncRequestOwnership>
type SyncSetters = {
  setScene: Dispatch<SetStateAction<NodeSubscriptionSyncScene>>
  setConfirmation: Dispatch<SetStateAction<NodeSubscriptionSyncTarget | null>>
}
type ReadContext = SyncSetters & { nodeUuid: string; ownership: RequestOwnership }

function syncReadScene(snapshot: Awaited<ReturnType<typeof readSubscriptionSync>>, ownership: RequestOwnership, notice?: SyncNotice) {
  const expected = ownership.receipt.current
  const scene = sceneForSyncSnapshot(snapshot, expected)
  if (expected && !matchesQueuedSync(snapshot, expected)) ownership.receipt.current = null
  if (notice === 'unknown_result') return subscriptionSyncScene(notice, scene.target)
  if (notice === 'needs_refresh' && scene.canConfirm) return { ...scene, phase: notice }
  return scene
}

async function refreshSync(context: ReadContext, notice?: SyncNotice): Promise<void> {
  const { ownership, nodeUuid, setScene, setConfirmation } = context
  if (ownership.submitting.current) return
  const current = ++ownership.epoch.current
  setConfirmation(null)
  setScene(subscriptionSyncScene('loading'))
  try {
    const snapshot = await readSubscriptionSync(nodeUuid)
    if (current === ownership.epoch.current) setScene(syncReadScene(snapshot, ownership, notice))
  } catch {
    if (current === ownership.epoch.current) setScene(subscriptionSyncScene(notice ?? 'unavailable'))
  }
}

function acceptQueuedSync(context: ReadContext, target: NodeSubscriptionSyncTarget, receipt: SyncQueuedReceipt): void {
  context.ownership.receipt.current = receipt
  context.setConfirmation(null)
  context.setScene(subscriptionSyncScene('queued', { ...target, generation: receipt.generation }))
}

async function requestSync(context: ReadContext, target: NodeSubscriptionSyncTarget): Promise<void> {
  const { ownership, setScene } = context
  if (ownership.submitting.current || target.nodeUuid !== context.nodeUuid) return
  const current = ++ownership.epoch.current
  ownership.submitting.current = true
  ownership.receipt.current = null
  setScene(subscriptionSyncScene('submitting', target))
  let notice: SyncNotice | undefined
  try {
    const receipt = await queueSubscriptionSync(target)
    if (current === ownership.epoch.current) acceptQueuedSync(context, target, receipt)
  } catch (error) {
    notice = isSubscriptionSyncConflict(error) ? 'needs_refresh' : 'unknown_result'
  } finally {
    ownership.submitting.current = false
  }
  if (notice && current === ownership.epoch.current) await refreshSync(context, notice)
}

function startSyncConfirmation(scene: NodeSubscriptionSyncScene, onConfirm: SyncSetters['setConfirmation']): void {
  if (scene.canConfirm && scene.target) onConfirm(Object.freeze({ ...scene.target }))
}

function confirmSync(context: ReadContext, scene: NodeSubscriptionSyncScene, intent: NodeSubscriptionSyncTarget | null): void {
  if (intent && scene.canConfirm && sameSyncScope(scene.target, intent)) void requestSync(context, intent)
}

export function useNodeSubscriptionSync(nodeUuid: string) {
  const ownership = useSyncRequestOwnership()
  const [scene, setScene] = useState(subscriptionSyncScene('unread'))
  const [confirmation, setConfirmation] = useState<NodeSubscriptionSyncTarget | null>(null)
  const context = useMemo(() => ({ nodeUuid, ownership, setScene, setConfirmation }), [nodeUuid, ownership])
  const refresh = useCallback(() => { void refreshSync(context) }, [context])
  useEffect(() => {
    refresh()
    return () => { ownership.epoch.current += 1 }
  }, [ownership, refresh])
  return {
    ...scene, confirmation, onRefresh: refresh,
    onOpenConfirmation: () => startSyncConfirmation(scene, setConfirmation),
    onCloseConfirmation: () => setConfirmation(null),
    onConfirm: () => confirmSync(context, scene, confirmation),
  }
}
