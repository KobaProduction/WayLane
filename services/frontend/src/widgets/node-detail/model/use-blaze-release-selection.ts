import { useMemo, useRef, useState } from 'react'
import { queueBlazeRelease } from '@/features/manage-server-runtime'
import { confirmedArchiveRuntime } from './blaze-archive-replacement'
import { blazeQueueOutcomeUnknown } from './blaze-node-profile'
import {
  confirmedBlazeRuntime, exactReleaseConfirmation, releaseCommand, releaseMayStart,
  type OfficialRelease, type ReleaseCommand,
} from './blaze-release-catalog'
import { useBlazeReleaseCatalog } from './use-blaze-release-catalog'
import type { BlazeNodePanelState } from './use-blaze-node-panel'

type Choice = { version: OfficialRelease; command: ReleaseCommand }
type Result = 'idle' | 'stale' | 'queued' | 'unknown' | 'rejected'
type CatalogPanel = Pick<BlazeNodePanelState, 'base' | 'canManage' | 'lifecycle' | 'error' | 'busy' | 'managed' | 'unresolved' | 'refresh'>

type QueuedRelease = { tag: string; generation: number }

function canSendRelease(state: CatalogPanel, command: ReleaseCommand) {
  return stoppedSlot(state) && command.expected_generation === state.lifecycle?.generation
}

function requestResult(reason: unknown): Result {
  const status = reason && typeof reason === 'object' && 'status' in reason ? reason.status : null
  return status === 409 ? 'stale' : blazeQueueOutcomeUnknown(reason) ? 'unknown' : 'rejected'
}

type Submission = { result: Result; receipt?: QueuedRelease }

async function dispatchRelease(base: string, { command, version }: Choice): Promise<Submission> {
  try {
    const generation = await queueBlazeRelease(base, command)
    return { result: 'queued', receipt: { tag: version.tag, generation } }
  } catch (reason) {
    return { result: requestResult(reason) }
  }
}

function useCatalogAction(state: CatalogPanel) {
  const request = useRef(false)
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<Result>('idle')
  const [receipt, setReceipt] = useState<QueuedRelease | null>(null)
  const submit = async (choice: Choice) => {
    if (request.current || !canSendRelease(state, choice.command)) return
    request.current = true
    setSending(true)
    try {
      const outcome = await dispatchRelease(state.base, choice)
      if (outcome.receipt) setReceipt(outcome.receipt)
      setResult(outcome.result)
    } finally {
      try { await state.refresh() } finally { request.current = false; setSending(false) }
    }
  }
  return { sending, result, setResult, receipt, submit }
}

function stoppedSlot(state: CatalogPanel) {
  return state.canManage && state.managed && !state.busy && !state.error &&
    !state.unresolved && releaseMayStart(state.lifecycle)
}

export function useBlazeReleaseSelection(state: CatalogPanel, archiveConfirmed: boolean) {
  const catalog = useBlazeReleaseCatalog(state.base, state.lifecycle?.generation, state.lifecycle?.status)
  const [selected, setSelected] = useState('')
  const [review, setReview] = useState<Choice | null>(null)
  const confirmed = useMemo(() => {
    const archive = archiveConfirmed ? confirmedArchiveRuntime(state.lifecycle) : null
    return archive ?? confirmedBlazeRuntime(state.lifecycle)
  }, [state.lifecycle, archiveConfirmed])
  const action = useCatalogAction(state)
  const selection = catalog.value?.releases.find(row => row.id === selected)
  const needsRead = action.result === 'unknown' || receiptAwaitingRead(action.receipt, state.lifecycle?.generation)
  const blocked = !stoppedSlot(state) || action.sending || catalog.reading || catalog.failed || needsRead
  const command = !blocked && catalog.value && selection && state.lifecycle
    ? releaseCommand(catalog.value, selection.id, state.lifecycle.generation) : null
  return { catalog, selected, setSelected, review, setReview, confirmed, action, selection, command }
}

export function receiptAwaitingRead(receipt: QueuedRelease | null, observedGeneration: number | undefined): boolean {
  return receipt !== null && (observedGeneration === undefined || observedGeneration < receipt.generation)
}

export function reviewIsCurrent(review: Choice | null, command: ReleaseCommand | null) {
  return review !== null && exactReleaseConfirmation(review.command, command)
}
