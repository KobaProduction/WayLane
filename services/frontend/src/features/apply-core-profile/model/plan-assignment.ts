import { readPlan, requestPlan, submitPlan } from '../api/assignment-transport'
import { assignmentRequest, type BlazeTarget } from './assignment-target'
import { confirmRequest, failedPlan, isUnresolvedAssignment, observeSubmission, planErrorCode, previewReceipt, type AssignmentPlan, type Plan } from './assignment-receipt'

export async function planAssignment(url: string, revision: number, target: BlazeTarget): Promise<AssignmentPlan> {
  const request = assignmentRequest(target, revision)
  const started = Date.now()
  // The backend owns the 120 second TTL; count from before POST as a conservative local limit.
  const item: AssignmentPlan = {
    target, expiresAt: started + 120000, plan: { operation_id: '', status: 'error' },
  }
  if (!request) return item
  try {
    item.plan = await requestPlan(url, target.restore ? { ...request, rollback_revision: target.rollback_revision } : request)
    let receipt = item.plan
    while (receipt.status === 'checking' && receipt.operation_id && Date.now() < started + 55000) {
      await new Promise(resolve => setTimeout(resolve, 1250))
      receipt = await readPlan(url, item.plan.operation_id)
      if (receipt.operation_id !== item.plan.operation_id) return failedPlan(item, 'stale_profile')
    }
    return receipt.status === 'checking' ? failedPlan(item, 'plan_timeout') : previewReceipt(item, receipt)
  } catch (reason) { return failedPlan(item, planErrorCode(reason)) }
}

export const OBSERVATION_MS = 120000

export async function refreshSubmitted(url: string, item: AssignmentPlan, manual = false) {
  let receipt: Plan | null = null
  try { receipt = await readPlan(url, item.plan.operation_id) } catch { /* a lost GET is not a failed apply */ }
  const now = Date.now()
  // Only an acknowledged queue restarts observation, and only on an explicit
  // read-only recheck. An unverified response never re-arms mutation.
  return observeSubmission(manual && receipt?.status === 'queued' && receipt.operation_id === item.plan.operation_id
    ? { ...item, observeUntil: now + OBSERVATION_MS } : item, receipt, now)
}

export const awaitingReceipt = ({ plan }: AssignmentPlan) => plan.status === 'queued' || plan.status === 'verifying'

/** Resume observation of the exact attempted operation, never create or confirm another plan. */
export async function recheckAssignmentStatus(url: string, item: AssignmentPlan): Promise<AssignmentPlan> {
  if (!isUnresolvedAssignment(item)) return item
  return refreshSubmitted(url, item, true)
}

/** Used after a single change confirmation covering both the core and its saved configuration. */
export async function applyConfirmedPlan(url: string, item: AssignmentPlan, revision: number) {
  const body = confirmRequest(item, revision, true, Date.now())
  if (!body) return failedPlan(item, 'stale_profile')
  let result: AssignmentPlan = { ...item, observeUntil: Date.now() + OBSERVATION_MS }
  try {
    await submitPlan(url, body)
    result = { ...result, plan: { ...result.plan, status: 'queued' } }
  } catch (reason) {
    const code = planErrorCode(reason, true)
    if (code !== 'status_unknown') return failedPlan(item, code)
    result = observeSubmission(result, null, Date.now())
  }
  while (awaitingReceipt(result)) {
    await new Promise(resolve => setTimeout(resolve, 2000))
    result = await refreshSubmitted(url, result)
  }
  return result
}
