import {
  confirmedArchiveRuntime, replacementFence, replacementReadback,
  type BlazeReplacement,
} from './blaze-archive-replacement'
import { confirmedBlazeRuntime } from './blaze-release-catalog'
import { useBlazeReplacementReads } from './use-blaze-replacement-reads'
import type { BlazeNodePanelState } from './use-blaze-node-panel'

export type BlazeArchiveTarget = Pick<BlazeNodePanelState, 'node' | 'base' | 'refresh' | 'busy' | 'canManage' | 'error' | 'unresolved' | 'lifecycle' | 'profile' | 'access'>

export function archiveNodeCapable(state: BlazeArchiveTarget) {
  return state.node.capabilities.includes('blazecore.replacement.v1')
}

export function activeReplacementTransaction(current: BlazeReplacement | null) {
  return current !== null && ['preparing', 'prepared', 'confirming', 'reconciling', 'rollback_unknown'].includes(current.phase)
}

type SourceFence = ReturnType<typeof replacementFence>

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

export function useBlazeArchiveReplacement(state: BlazeArchiveTarget) {
  const reads = useBlazeReplacementReads(state.base, state.node.node_uuid, state.refresh)
  return { reads, ...runtimeEvidence(state, reads) }
}
