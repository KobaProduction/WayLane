import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getAuthToken } from '@/shared/lib/authStorage'
import {
  freshPrepareAcknowledgement, preparedForInstall, sameBaseline, sameInstallOperation,
  type InstallBaseline, type InstallChoice,
} from './blaze-archive-install-intent'
import { fetchInstallBaseline, fetchReplacement, postConfirmReplacement, postPrepareReplacement } from './blaze-archive-replacement-api'
import type { ArchiveRelease, BlazeReplacement, PrepareReplacement } from './blaze-archive-replacement'

export type ArchiveAttempt = { kind: 'prepare'; command: PrepareReplacement; previousId: string | null } | { kind: 'confirm'; receipt: BlazeReplacement }
type WriteResult = 'idle' | 'stale' | 'unknown' | 'rejected' | 'cancelled' | 'not-ready'
type InstallPhase = 'starting' | 'waiting' | 'checking'
type Stage = InstallPhase | 'confirming' | null
type Scope = { base: string; nodeUuid: string }
type Context = {
  scope: Scope
  actor: number | null
  allowed: boolean
  selected: ArchiveRelease | undefined
  catalogRevision: string | null
  baseline: InstallBaseline | null
  operation: BlazeReplacement | null
  pending: boolean
  failed: boolean
  accept: (op: BlazeReplacement) => void
}
type Intent = {
  scope: Scope
  actor: number
  token: string
  route: string
  choice: InstallChoice
  phase: InstallPhase
  ack: BlazeReplacement | null
  deadline: number
  controller: AbortController
  timer: ReturnType<typeof setTimeout> | null
}
type Slot = { intent: Intent | null; sending: boolean; mounted: boolean }
type Feedback = {
  stage: (value: Stage) => void
  result: (value: WriteResult) => void
  attempt: (value: ArchiveAttempt | null) => void
}

const readbackWindowMs = 45_000
const prepareWindowMs = 15_000

function failure(reason: unknown): WriteResult {
  const status = reason && typeof reason === 'object' && 'status' in reason ? reason.status : null
  if (status === 409 || status === 410) return 'stale'
  return typeof status !== 'number' || status >= 500 || status === 408 ? 'unknown' : 'rejected'
}

function retainScope(intent: Intent, latest: Context) {
  return latest.actor === intent.actor && latest.scope.base === intent.scope.base && latest.scope.nodeUuid === intent.scope.nodeUuid
    && getAuthToken() === intent.token && window.location.hash === intent.route
}

function retainSelection(intent: Intent, latest: Context) {
  const { choice } = intent
  return latest.selected?.id === choice.release.id && latest.selected.status === 'preparable' && latest.selected.version === choice.release.version
    && latest.selected.archive_digest === choice.command.expected_digest && latest.catalogRevision === choice.command.catalog_revision
    && sameBaseline(choice.baseline, latest.baseline)
}

function stillAllowed(slot: Slot, intent: Intent, latest: Context) {
  return slot.mounted && slot.intent === intent && latest.allowed && Date.now() < intent.deadline
    && retainScope(intent, latest) && retainSelection(intent, latest)
}

function clearIntent(slot: Slot, intent: Intent, abort: boolean) {
  if (slot.intent !== intent) return false
  slot.intent = null
  if (intent.timer !== null) clearTimeout(intent.timer)
  if (abort) intent.controller.abort()
  return true
}

function endIntent(slot: Slot, intent: Intent, feedback: Feedback, outcome: WriteResult) {
  if (!clearIntent(slot, intent, true) || !slot.mounted) return
  feedback.stage(null)
  feedback.result(outcome)
}

function scheduleExpiry(slot: Slot, intent: Intent, feedback: Feedback) {
  if (intent.timer !== null) clearTimeout(intent.timer)
  intent.timer = setTimeout(() => {
    endIntent(slot, intent, feedback, intent.phase === 'starting' ? 'unknown' : 'not-ready')
  }, Math.max(0, intent.deadline - Date.now()))
}

function createIntent(latest: Context, choice: InstallChoice): Intent | null {
  const token = getAuthToken()
  if (!token || latest.actor === null || !latest.allowed || latest.pending || latest.failed) return null
  const intent: Intent = { scope: latest.scope, actor: latest.actor, token, route: window.location.hash, choice,
    phase: 'starting', ack: null, deadline: Date.now() + prepareWindowMs, controller: new AbortController(), timer: null }
  return retainSelection(intent, latest) ? intent : null
}

async function startPreparation(slot: Slot, intent: Intent, current: () => Context, feedback: Feedback) {
  try {
    const op = await postPrepareReplacement(intent.scope, intent.choice.command, intent.controller.signal)
    if (!stillAllowed(slot, intent, current())) return endIntent(slot, intent, feedback, 'cancelled')
    if (!freshPrepareAcknowledgement(op, intent.choice, Date.now())) return endIntent(slot, intent, feedback, 'unknown')
    intent.ack = op
    intent.phase = 'waiting'
    intent.deadline = Math.min(Date.now() + readbackWindowMs, Date.parse(op.expires_at))
    scheduleExpiry(slot, intent, feedback)
    current().accept(op)
    feedback.stage('waiting')
  } catch (reason) { endIntent(slot, intent, feedback, failure(reason)) }
}

function sameReadback(candidate: BlazeReplacement, latest: BlazeReplacement) {
  return sameInstallOperation(candidate, latest) && candidate.fingerprint === latest.fingerprint
}

async function dispatchOnce(slot: Slot, intent: Intent, candidate: BlazeReplacement, current: () => Context, feedback: Feedback) {
  // Consuming the mount-local authorization happens synchronously before invoking the network.
  if (!clearIntent(slot, intent, false)) return
  slot.sending = true
  feedback.stage('confirming')
  feedback.attempt({ kind: 'confirm', receipt: candidate })
  try {
    const receipt = await postConfirmReplacement(intent.scope, candidate, intent.controller.signal)
    if (slot.mounted && retainScope(intent, current())) current().accept(receipt)
  } catch (reason) {
    if (slot.mounted && retainScope(intent, current())) feedback.result(failure(reason))
  } finally {
    slot.sending = false
    if (slot.mounted) feedback.stage(null)
  }
}

function observedCandidate(latest: Context, expected: BlazeReplacement) {
  return !latest.pending && !latest.failed && latest.operation?.phase === 'prepared'
    && latest.operation.activation_ready && sameReadback(expected, latest.operation)
}

async function verifyAndDispatch(slot: Slot, intent: Intent, candidate: BlazeReplacement, current: () => Context, feedback: Feedback) {
  const { signal } = intent.controller
  try {
    const [latest, baseline] = await Promise.all([fetchReplacement(intent.scope, signal), fetchInstallBaseline(intent.scope.base, signal)])
    if (!stillAllowed(slot, intent, current())) return endIntent(slot, intent, feedback, 'cancelled')
    if (!latest || !sameReadback(candidate, latest) || !observedCandidate(current(), latest) || !sameBaseline(intent.choice.baseline, baseline))
      return endIntent(slot, intent, feedback, 'stale')
    if (!intent.ack || !preparedForInstall(intent.ack, latest, intent.choice, Date.now()))
      return endIntent(slot, intent, feedback, 'not-ready')
    await dispatchOnce(slot, intent, latest, current, feedback)
  } catch (reason) { endIntent(slot, intent, feedback, failure(reason)) }
}

function observeCandidate(slot: Slot, latest: Context, readCurrent: () => Context, feedback: Feedback) {
  const intent = slot.intent
  if (!intent) return
  if (!stillAllowed(slot, intent, latest)) return endIntent(slot, intent, feedback, 'cancelled')
  if (intent.phase !== 'waiting' || !intent.ack || latest.pending) return
  if (latest.failed) return endIntent(slot, intent, feedback, 'unknown')
  const candidate = latest.operation
  if (!candidate || !sameInstallOperation(intent.ack, candidate)) return endIntent(slot, intent, feedback, 'stale')
  if (candidate.phase === 'preparing') return
  if (!preparedForInstall(intent.ack, candidate, intent.choice, Date.now())) return endIntent(slot, intent, feedback, 'not-ready')
  intent.phase = 'checking'
  feedback.stage('checking')
  void verifyAndDispatch(slot, intent, candidate, readCurrent, feedback)
}

function startInstall(slot: Slot, choice: InstallChoice, current: () => Context, feedback: Feedback) {
  if (!slot.mounted || slot.intent || slot.sending) return
  const intent = createIntent(current(), choice)
  if (!intent) return
  slot.intent = intent
  feedback.stage('starting')
  feedback.result('idle')
  feedback.attempt({ kind: 'prepare', command: choice.command, previousId: choice.previousId })
  scheduleExpiry(slot, intent, feedback)
  void startPreparation(slot, intent, current, feedback)
}

function useInstallMount(slot: Slot, scope: Scope, cancel: () => void) {
  useEffect(() => {
    slot.mounted = true
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === 'token') cancel() }
    window.addEventListener('storage', onStorage)
    window.addEventListener('hashchange', cancel)
    window.addEventListener('pagehide', cancel)
    return () => {
      slot.mounted = false
      if (slot.intent) clearIntent(slot, slot.intent, true)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('hashchange', cancel)
      window.removeEventListener('pagehide', cancel)
    }
  }, [slot, scope.base, scope.nodeUuid, cancel])
}

export function useBlazeOneInstall(context: Context) {
  const { current: slot } = useRef<Slot>({ intent: null, sending: false, mounted: false })
  const latest = useRef(context)
  const [stage, setStage] = useState<Stage>(null)
  const [result, setResult] = useState<WriteResult>('idle')
  const [attempt, setAttempt] = useState<ArchiveAttempt | null>(null)
  const feedback = useRef<Feedback>({ stage: setStage, result: setResult, attempt: setAttempt }).current
  const current = useCallback(() => latest.current, [])
  const cancel = useCallback(() => { if (slot.intent) endIntent(slot, slot.intent, feedback, 'cancelled') }, [slot, feedback])
  useLayoutEffect(() => { latest.current = context }, [context])
  useInstallMount(slot, context.scope, cancel)
  useEffect(() => { observeCandidate(slot, context, current, feedback) }, [slot, context, current, feedback])
  const install = (choice: InstallChoice) => startInstall(slot, choice, current, feedback)
  return { busy: stage !== null, confirming: stage === 'confirming', canCancel: stage !== null && stage !== 'confirming',
    result, attempt, setResult, install, cancel }
}
