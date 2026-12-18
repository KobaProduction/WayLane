import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { fetchArchiveReleases, fetchReplacement } from './blaze-archive-replacement-api'
import type { ArchiveCatalog, BlazeReplacement, ReplacementPhase } from './blaze-archive-replacement'

type Read<T> = { value: T | null; pending: boolean; failed: boolean }
type SetRead<T> = Dispatch<SetStateAction<Read<T>>>
type Reader<T> = (signal: AbortSignal) => Promise<T | null>
type ReadFence = { serial: number; manual: AbortController | null }
type Match<T> = (previous: T | null, incoming: T) => boolean

function invalidateRead(fence: ReadFence) {
  fence.serial += 1
  fence.manual?.abort()
  fence.manual = null
}

async function receiveScopedRead<T>(fetch: Reader<T>, signal: AbortSignal, setRead: SetRead<T>) {
  try {
    const value = await fetch(signal)
    if (signal.aborted) return null
    setRead({ value, pending: false, failed: false })
    return { value }
  } catch {
    if (!signal.aborted) setRead(old => ({ ...old, pending: false, failed: true }))
    return null
  }
}

async function refreshScopedRead<T>(fence: ReadFence, fetch: Reader<T>, setRead: SetRead<T>) {
  invalidateRead(fence)
  const controller = new AbortController()
  fence.manual = controller
  setRead(old => ({ ...old, pending: true, failed: false }))
  try {
    return await receiveScopedRead(fetch, controller.signal, setRead)
  } finally {
    if (fence.manual === controller) fence.manual = null
  }
}

async function pollScopedRead<T>(fence: ReadFence, fetch: Reader<T>, setRead: SetRead<T>, signal: AbortSignal, match: Match<T>) {
  if (fence.manual || signal.aborted) return
  const serial = fence.serial
  try {
    const value = await fetch(signal)
    if (value === null || signal.aborted || serial !== fence.serial) return
    setRead(old => !signal.aborted && serial === fence.serial && match(old.value, value)
      ? { value, pending: false, failed: false } : old)
  } catch {
    // A missed observation cannot promote or retire the operation.
  }
}

function useScopedRead<T>(fetch: Reader<T>) {
  const [read, setRead] = useState<Read<T>>({ value: null, pending: true, failed: false })
  const { current: fence } = useRef<ReadFence>({ serial: 0, manual: null })
  const refresh = useCallback(() => refreshScopedRead(fence, fetch, setRead), [fence, fetch])
  const poll = useCallback((signal: AbortSignal, match: Match<T>) => pollScopedRead(fence, fetch, setRead, signal, match), [fence, fetch])
  useEffect(() => {
    void refresh()
    return () => invalidateRead(fence)
  }, [fence, refresh])
  const accept = (value: T) => { invalidateRead(fence); setRead({ value, pending: false, failed: false }) }
  return { ...read, refresh, poll, accept }
}

const intervalMs = 2_000
const observationWindowMs = 45_000
const steps: Record<ReplacementPhase, number> = {
  preparing: 0, prepared: 1, confirming: 2, reconciling: 3, running: 4, rolled_back: 4, failed: 4, expired: 4, rollback_unknown: 4,
}
function pollingPhase(phase: ReplacementPhase) {
  return phase === 'preparing' || phase === 'confirming' || phase === 'reconciling'
}

function sameOperation(previous: BlazeReplacement, incoming: BlazeReplacement) {
  return previous.operation_id === incoming.operation_id && previous.node_uuid === incoming.node_uuid
    && previous.release_id === incoming.release_id && previous.archive_digest === incoming.archive_digest
    && previous.base_generation === incoming.base_generation && previous.base_profile_revision === incoming.base_profile_revision
    && previous.expires_at === incoming.expires_at
}

function advancesSameOperation(previous: BlazeReplacement | null, incoming: BlazeReplacement) {
  if (!previous || !pollingPhase(previous.phase) || !sameOperation(previous, incoming)) return false
  if (steps[incoming.phase] < steps[previous.phase]) return false
  return previous.phase === 'preparing' || previous.fingerprint === incoming.fingerprint
}

type Poll = (signal: AbortSignal, match: Match<BlazeReplacement>) => Promise<void>
function beginReplacementPolling(operationId: string, expiry: string, poll: Poll) {
  const controller = new AbortController()
  const deadline = Math.min(Date.now() + observationWindowMs, Date.parse(expiry))
  const cutoff = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()))
  let timer: ReturnType<typeof setTimeout> | undefined
  function schedule() {
    if (!controller.signal.aborted && Date.now() + intervalMs < deadline) timer = setTimeout(tick, intervalMs)
  }
  async function tick() {
    if (controller.signal.aborted || Date.now() >= deadline) return
    await poll(controller.signal, (old, next) => next.operation_id === operationId && advancesSameOperation(old, next))
    schedule()
  }
  schedule()
  return () => { controller.abort(); clearTimeout(timer); clearTimeout(cutoff) }
}

function useReplacementPolling(value: BlazeReplacement | null, nodeUuid: string, poll: Poll) {
  const active = value && value.node_uuid === nodeUuid && pollingPhase(value.phase) ? value : null
  const id = active?.operation_id
  const expiry = active?.expires_at
  useEffect(() => {
    if (id && expiry) return beginReplacementPolling(id, expiry, poll)
  }, [id, expiry, nodeUuid, poll])
}

type TerminalFence = { watched: string | null; committed: Set<string>; pending: Map<string, Promise<void>> }
function terminalProven(value: BlazeReplacement) {
  if (value.phase === 'rolled_back') return true
  return value.phase === 'running' && value.result_generation !== null && value.result_generation > value.base_generation
    && value.result_profile_revision !== null && value.result_epoch !== null
}

function refreshTerminal(fence: TerminalFence, nodeUuid: string, value: BlazeReplacement | null, refreshLifecycle: () => Promise<void>) {
  if (!value || value.node_uuid !== nodeUuid || !terminalProven(value)) return null
  const key = nodeUuid + '/' + value.operation_id
  if (fence.watched !== key) return null
  if (fence.committed.has(key)) return fence.pending.get(key) ?? null
  fence.committed.add(key)
  const pending = refreshLifecycle().catch(() => undefined).finally(() => { fence.pending.delete(key) })
  fence.pending.set(key, pending)
  return pending
}

function useTerminalLifecycleRefresh(value: BlazeReplacement | null, nodeUuid: string, refreshLifecycle: () => Promise<void>) {
  const { current: fence } = useRef<TerminalFence>({ watched: null, committed: new Set(), pending: new Map() })
  const observe = useCallback((candidate: BlazeReplacement | null) => refreshTerminal(fence, nodeUuid, candidate, refreshLifecycle),
    [fence, nodeUuid, refreshLifecycle])
  useEffect(() => {
    if (!value || value.node_uuid !== nodeUuid) return
    if (pollingPhase(value.phase) || value.phase === 'prepared') fence.watched = nodeUuid + '/' + value.operation_id
    else void observe(value)
  }, [fence, value, nodeUuid, observe])
  return observe
}

export type BlazeArchiveCatalogReader = typeof fetchArchiveReleases

export function useBlazeReplacementReads(base: string, nodeUuid: string, refreshLifecycle: () => Promise<void>, source = fetchArchiveReleases) {
  const readCatalogue = useCallback((signal: AbortSignal) => source(base, signal), [base, source])
  const readOperation = useCallback((signal: AbortSignal) => fetchReplacement({ base, nodeUuid }, signal), [base, nodeUuid])
  const catalog = useScopedRead<ArchiveCatalog>(readCatalogue)
  const operation = useScopedRead<BlazeReplacement>(readOperation)
  useReplacementPolling(operation.value, nodeUuid, operation.poll)
  const onTerminal = useTerminalLifecycleRefresh(operation.value, nodeUuid, refreshLifecycle)
  const refreshAll = async () => {
    const catalogRead = catalog.refresh()
    const fresh = await operation.refresh()
    await Promise.all([catalogRead, onTerminal(fresh?.value ?? null) ?? refreshLifecycle()])
    return fresh
  }
  return { catalog, operation, refreshAll }
}
