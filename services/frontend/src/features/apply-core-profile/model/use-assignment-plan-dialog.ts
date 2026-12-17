import { useEffect, useRef, useState } from 'react'
import { submitPlan } from '../api/assignment-transport'
import { confirmRequest, failedPlan, isUnresolvedAssignment, observeSubmission, planErrorCode, type AssignmentPlan } from './assignment-receipt'
import { awaitingReceipt, OBSERVATION_MS, recheckAssignmentStatus, refreshSubmitted } from './plan-assignment'

export interface AssignmentDialogStateInput {
  url: string
  revision: number
  initial: AssignmentPlan[]
  onClose: (submitted: boolean, unresolved: AssignmentPlan[]) => void
}

function useOperationState(initial: AssignmentPlan[]) {
  const [results, setResults] = useState(initial)
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [statusCheck, setStatusCheck] = useState<string | null>(null)
  const writing = useRef(false)
  const reading = useRef(false)
  const confirmedOperations = useRef(new Set<string>())
  return { results, setResults, accepted, setAccepted, busy, setBusy, statusCheck, setStatusCheck, writing, reading, confirmedOperations }
}

type OperationState = ReturnType<typeof useOperationState>

function observationDelay(results: AssignmentPlan[]) {
  const pending = results.filter(item => awaitingReceipt(item) || item.plan.status === 'ready')
  if (!pending.length) return null
  const deadlines = pending.map(item => awaitingReceipt(item) ? item.observeUntil ?? item.expiresAt : item.expiresAt)
  const expiry = Math.max(0, Math.min(...deadlines) - Date.now())
  return pending.some(awaitingReceipt) ? Math.min(2000, expiry) : expiry
}

function observePlan(url: string, item: AssignmentPlan, now: number) {
  if (item.plan.status === 'ready' && now >= item.expiresAt) return failedPlan(item, 'stale_profile')
  if (!awaitingReceipt(item)) return item
  return now >= (item.observeUntil ?? item.expiresAt)
    ? observeSubmission(item, null, now) : refreshSubmitted(url, item)
}

function useObservation(url: string, state: OperationState) {
  const { results, busy, statusCheck, writing, reading, setResults } = state
  useEffect(() => {
    if (busy || statusCheck) return
    const delay = observationDelay(results)
    if (delay === null) return
    let cancelled = false
    const timer = setTimeout(async () => {
      const now = Date.now()
      const next = await Promise.all(results.map(item => observePlan(url, item, now)))
      if (!cancelled && !writing.current && !reading.current) setResults(next)
    }, delay)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [url, results, busy, statusCheck, writing, reading, setResults])
}

function replaceResult(state: OperationState, item: AssignmentPlan, updated: AssignmentPlan) {
  state.setResults(current => current.map(previous => previous === item ? updated : previous))
}

async function checkStatus(url: string, state: OperationState, item: AssignmentPlan) {
  const { reading, writing, setStatusCheck } = state
  if (writing.current || reading.current || item.plan.error_code !== 'status_unknown' || !isUnresolvedAssignment(item)) return
  reading.current = true
  setStatusCheck(item.target.node_uuid)
  try {
    replaceResult(state, item, await recheckAssignmentStatus(url, item))
  } finally { reading.current = false; setStatusCheck(null) }
}

async function submitAndObserve(url: string, operation: AssignmentPlan, body: NonNullable<ReturnType<typeof confirmRequest>>) {
  try {
    await submitPlan(url, body)
    // An HTTP success acknowledges receipt, not activation.
    return { ...operation, plan: { ...operation.plan, status: 'queued' as const } }
  } catch (reason) {
    const code = planErrorCode(reason, true)
    return code === 'status_unknown' ? observeSubmission(operation, null, Date.now()) : failedPlan(operation, code)
  }
}

async function confirmOne(input: AssignmentDialogStateInput, state: OperationState, item: AssignmentPlan) {
  const operationId = item.plan.operation_id
  if (state.confirmedOperations.current.has(operationId)) return
  const now = Date.now()
  const body = confirmRequest(item, input.revision, state.accepted, now)
  if (!body) return replaceResult(state, item, failedPlan(item, 'stale_profile'))
  state.confirmedOperations.current.add(operationId)
  const operation = { ...item, observeUntil: now + OBSERVATION_MS }
  replaceResult(state, item, await submitAndObserve(input.url, operation, body))
}

async function commitReady(input: AssignmentDialogStateInput, state: OperationState, ready: AssignmentPlan[], risk: boolean) {
  const { writing, reading, accepted, setBusy } = state
  if (writing.current || reading.current || (risk && !accepted)) return
  writing.current = true
  setBusy(true)
  try {
    await Promise.all(ready.map(item => confirmOne(input, state, item)))
  } finally { writing.current = false; setBusy(false) }
}

export function useAssignmentPlanDialog(input: AssignmentDialogStateInput) {
  const state = useOperationState(input.initial)
  useObservation(input.url, state)
  const { results, accepted, setAccepted, busy, statusCheck, writing, reading, confirmedOperations } = state
  const ready = results.filter(({ plan }) => plan.status === 'ready')
  const risk = ready.some(({ plan }) => plan.disruptive)
  const close = () => {
    if (!writing.current && !reading.current) input.onClose(confirmedOperations.current.size > 0, results.filter(isUnresolvedAssignment))
  }
  return {
    results, accepted, setAccepted, busy, statusCheck, close, ready, risk,
    onOpenChange: (open: boolean) => { if (!open) close() },
    checkStatus: (item: AssignmentPlan) => checkStatus(input.url, state, item),
    commit: () => commitReady(input, state, ready, risk),
  }
}
