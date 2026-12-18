import { useRef, useState } from 'react'
import { postConfirmReplacement, postPrepareReplacement } from './blaze-archive-replacement-api'
import {
  confirmableReplacement, confirmedArchiveRuntime, prepareReplacement, replacementFence, replacementReadback, samePrepare,
  type ArchiveRelease, type BlazeReplacement, type PrepareReplacement,
} from './blaze-archive-replacement'
import { confirmedBlazeRuntime } from './blaze-release-catalog'
import { useBlazeReplacementReads } from './use-blaze-replacement-reads'
import type { BlazeNodePanelState } from './use-blaze-node-panel'

export type ArchiveReview =
  | { kind: 'prepare'; selection: ArchiveRelease; command: PrepareReplacement }
  | { kind: 'confirm'; receipt: BlazeReplacement }
type WriteResult = 'idle' | 'stale' | 'unknown' | 'rejected'

function failure(reason: unknown): WriteResult {
  const status = reason && typeof reason === 'object' && 'status' in reason ? reason.status : null
  if (status === 409 || status === 410) return 'stale'
  return typeof status !== 'number' || status >= 500 || status === 408 ? 'unknown' : 'rejected'
}

function useReplacementWrite(base: string, nodeUuid: string, accept: (op: BlazeReplacement) => void) {
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<WriteResult>('idle')
  const [attempt, setAttempt] = useState<ArchiveReview | null>(null)
  const send = async (review: ArchiveReview) => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setResult('idle')
    setAttempt(review)
    try {
      const scope = { base, nodeUuid }
      const op = await (review.kind === 'prepare' ? postPrepareReplacement(scope, review.command) : postConfirmReplacement(scope, review.receipt))
      accept(op)
    } catch (reason) { setResult(failure(reason)) } finally { running.current = false; setBusy(false) }
  }
  return { busy, result, send, setResult, attempt }
}

export function archiveNodeCapable(state: BlazeNodePanelState) {
  return state.node.capabilities.includes('blazecore.replacement.v1')
}

export function activeReplacementTransaction(current: BlazeReplacement | null) {
  return current !== null && ['preparing', 'prepared', 'confirming', 'reconciling', 'rollback_unknown'].includes(current.phase)
}

type SourceFence = ReturnType<typeof replacementFence>

function nextPrepare(reads: ReturnType<typeof useBlazeReplacementReads>, selectedId: string, fence: SourceFence, activeDigest: string | null) {
  const { catalog, operation } = reads
  if (!catalog.value || catalog.pending || catalog.failed || !fence || activeReplacementTransaction(operation.value)) return null
  const command = prepareReplacement(catalog.value, selectedId, fence)
  return command?.expected_digest !== activeDigest ? command : null
}

function formEnabled(state: BlazeNodePanelState, reads: ReturnType<typeof useBlazeReplacementReads>, write: ReturnType<typeof useReplacementWrite>) {
  return state.canManage && !state.error && !state.busy && !state.unresolved && archiveNodeCapable(state)
    && !reads.operation.pending && !reads.operation.failed && !write.busy && write.result === 'idle'
}

function beforeArchiveCutover(phase: BlazeReplacement['phase']) {
  return ['preparing', 'prepared', 'rolled_back'].includes(phase)
}

function baselineReport(state: BlazeNodePanelState, current: BlazeReplacement | null, fence: SourceFence, operationVerified: boolean) {
  if (!current || !fence || fence.expected_generation !== current.base_generation
    || fence.expected_profile_revision !== current.base_profile_revision) return null
  const archive = confirmedArchiveRuntime(state.lifecycle)
  const runtime = archive ?? confirmedBlazeRuntime(state.lifecycle)
  if (!runtime) return null
  return { ...runtime, profileRevision: fence.expected_profile_revision,
    current: operationVerified && beforeArchiveCutover(current.phase), isArchive: archive !== null }
}

function reviewableWrite(state: BlazeNodePanelState, reads: ReturnType<typeof useBlazeReplacementReads>, write: ReturnType<typeof useReplacementWrite>, releaseId: string) {
  const fence = replacementFence(state.lifecycle, state.profile)
  const current = reads.operation.value
  const activeDigest = confirmedArchiveRuntime(state.lifecycle)?.image ?? null
  const enabled = formEnabled(state, reads, write)
  const preparation = enabled ? nextPrepare(reads, releaseId, fence, activeDigest) : null
  const confirmation = enabled && current && current.archive_digest !== activeDigest
    && confirmableReplacement(current, fence, Date.now()) ? current : null
  const operationVerified = !reads.operation.failed
  const accepted = operationVerified && current !== null && replacementReadback(current, state.lifecycle, state.profile)
  const baseline = baselineReport(state, current, fence, operationVerified)
  const rollbackConfirmed = current?.phase === 'rolled_back' && baseline?.current === true
  const archiveConfirmed = accepted || (baseline?.current === true && baseline.isArchive)
  return { current, preparation, confirmation, accepted, archiveConfirmed, rollbackConfirmed, activeDigest, baseline }
}

export function useBlazeArchiveReplacement(state: BlazeNodePanelState) {
  const reads = useBlazeReplacementReads(state.base, state.node.node_uuid, state.refresh)
  const write = useReplacementWrite(state.base, state.node.node_uuid, reads.operation.accept)
  const [selectedId, setSelectedId] = useState('')
  const [review, setReview] = useState<ArchiveReview | null>(null)
  const selected = reads.catalog.value?.releases.find(row => row.id === selectedId)
  const reviewable = reviewableWrite(state, reads, write, selectedId)
  return { reads, write, selectedId, setSelectedId, selected, review, setReview, ...reviewable }
}

export function archiveReviewCurrent(review: ArchiveReview | null, view: ReturnType<typeof useBlazeArchiveReplacement>) {
  if (!review) return false
  if (review.kind === 'prepare') return samePrepare(review.command, view.preparation)
  const latest = view.confirmation
  return latest !== null && latest.operation_id === review.receipt.operation_id && latest.fingerprint === review.receipt.fingerprint
    && Date.parse(latest.expires_at) > Date.now()
}


export function replacementWriteObserved(attempt: ArchiveReview | null, operation: BlazeReplacement | null) {
  if (!attempt || !operation) return false
  if (attempt.kind === 'confirm') {
    return operation.operation_id === attempt.receipt.operation_id && !['preparing', 'prepared'].includes(operation.phase)
  }
  const { command } = attempt
  return operation.release_id === command.release_id && operation.archive_digest === command.expected_digest
    && operation.base_generation === command.expected_generation && operation.base_profile_revision === command.expected_profile_revision
}
