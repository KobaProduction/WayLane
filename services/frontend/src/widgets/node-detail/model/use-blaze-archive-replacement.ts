import { useState } from 'react'
import { useAdmin } from '@/entities/administrator'
import { installBaseline, type InstallChoice } from './blaze-archive-install-intent'
import {
  confirmedArchiveRuntime, prepareReplacement, replacementFence, replacementReadback,
  type BlazeReplacement,
} from './blaze-archive-replacement'
import { confirmedBlazeRuntime } from './blaze-release-catalog'
import { useBlazeReplacementReads, type BlazeArchiveCatalogReader } from './use-blaze-replacement-reads'
import { useBlazeOneInstall, type ArchiveAttempt } from './use-blaze-one-install'
import type { BlazeNodePanelState } from './use-blaze-node-panel'

export type BlazeArchiveTarget = Pick<BlazeNodePanelState, 'node' | 'base' | 'refresh' | 'busy' | 'canManage' | 'error' | 'unresolved' | 'lifecycle' | 'profile' | 'access'>

export function archiveNodeCapable(state: BlazeArchiveTarget) {
  return state.node.capabilities.includes('blazecore.replacement.v1')
}

export function activeReplacementTransaction(current: BlazeReplacement | null) {
  return current !== null && ['preparing', 'prepared', 'confirming', 'reconciling', 'rollback_unknown'].includes(current.phase)
}

type SourceFence = ReturnType<typeof replacementFence>

function nextPrepare(reads: ReturnType<typeof useBlazeReplacementReads>, selectedId: string, fence: SourceFence, activeDigest: string | null) {
  const { catalog, operation } = reads
  if (!catalog.value || catalog.pending || catalog.failed || !fence || activeReplacementTransaction(operation.value)) return null
  const command = prepareReplacement(catalog.value, selectedId, {
    expected_generation: fence.expected_generation, expected_profile_revision: fence.expected_profile_revision,
  })
  return command?.expected_digest !== activeDigest ? command : null
}

function canInstallOnNode(state: BlazeArchiveTarget) {
  return state.canManage && !state.error && !state.unresolved && archiveNodeCapable(state)
}

function beforeArchiveCutover(phase: BlazeReplacement['phase']) {
  return ['preparing', 'prepared', 'rolled_back'].includes(phase)
}

function baselineReport(state: BlazeArchiveTarget, current: BlazeReplacement | null, fence: SourceFence, operationVerified: boolean) {
  if (!current || !fence || fence.expected_generation !== current.base_generation
    || fence.expected_profile_revision !== current.base_profile_revision) return null
  const archive = confirmedArchiveRuntime(state.lifecycle)
  const runtime = archive ?? confirmedBlazeRuntime(state.lifecycle)
  if (!runtime) return null
  return { ...runtime, profileRevision: fence.expected_profile_revision,
    current: operationVerified && beforeArchiveCutover(current.phase), isArchive: archive !== null }
}

function runtimeEvidence(state: BlazeArchiveTarget, reads: ReturnType<typeof useBlazeReplacementReads>) {
  const fence = replacementFence(state.lifecycle, state.profile)
  const current = reads.operation.value
  const activeDigest = confirmedArchiveRuntime(state.lifecycle)?.image ?? null
  const operationVerified = !reads.operation.failed
  const accepted = operationVerified && current !== null && replacementReadback(current, state.lifecycle, state.profile)
  const baseline = baselineReport(state, current, fence, operationVerified)
  const rollbackConfirmed = current?.phase === 'rolled_back' && baseline?.current === true
  const archiveConfirmed = accepted || (baseline?.current === true && baseline.isArchive)
  return { current, accepted, archiveConfirmed, rollbackConfirmed, activeDigest, baseline }
}

function installContext(state: BlazeArchiveTarget, reads: ReturnType<typeof useBlazeReplacementReads>, selectedId: string, actor: number | null) {
  const { catalog, operation } = reads
  return { scope: { base: state.base, nodeUuid: state.node.node_uuid }, actor, allowed: canInstallOnNode(state),
    selected: catalog.value?.releases.find(row => row.id === selectedId), catalogRevision: catalog.value?.catalog_revision ?? null,
    baseline: installBaseline(state.lifecycle, state.profile, state.access), operation: operation.value,
    pending: operation.pending, failed: operation.failed, accept: operation.accept }
}

function eligibleChoice(context: ReturnType<typeof installContext>, state: BlazeArchiveTarget,
  reads: ReturnType<typeof useBlazeReplacementReads>, write: ReturnType<typeof useBlazeOneInstall>, activeDigest: string | null): InstallChoice | null {
  if (!context.allowed || !context.actor || !context.baseline || !context.selected || context.pending || context.failed) return null
  if (state.busy || write.busy || write.result !== 'idle') return null
  const command = nextPrepare(reads, context.selected.id, context.baseline, activeDigest)
  return command ? { command, release: context.selected, baseline: context.baseline, previousId: context.operation?.operation_id ?? null } : null
}

export function useBlazeArchiveReplacement(state: BlazeArchiveTarget, source?: BlazeArchiveCatalogReader) {
  const { admin } = useAdmin()
  const reads = useBlazeReplacementReads(state.base, state.node.node_uuid, state.refresh, source)
  const [selectedId, setSelectedId] = useState('')
  const context = installContext(state, reads, selectedId, admin?.id ?? null)
  const write = useBlazeOneInstall(context)
  const runtime = runtimeEvidence(state, reads)
  const choice = eligibleChoice(context, state, reads, write, runtime.activeDigest)
  function select(id: string) {
    if (id !== selectedId) write.cancel()
    setSelectedId(id)
  }
  return { reads, write, selectedId, select, choice, ...runtime }
}

export function replacementWriteObserved(attempt: ArchiveAttempt | null, operation: BlazeReplacement | null) {
  if (!attempt || !operation) return false
  if (attempt.kind === 'confirm') {
    return operation.operation_id === attempt.receipt.operation_id && !['preparing', 'prepared'].includes(operation.phase)
  }
  const { command } = attempt
  return operation.operation_id !== attempt.previousId && operation.release_id === command.release_id
    && operation.archive_digest === command.expected_digest
    && operation.base_generation === command.expected_generation && operation.base_profile_revision === command.expected_profile_revision
}
