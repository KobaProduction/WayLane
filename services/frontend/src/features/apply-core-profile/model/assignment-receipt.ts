import { assignmentRequest, type BlazeTarget } from './assignment-target'

// Only a receipt from the node's preflight selects a mode. A core version,
// container image or local editor feature flag cannot establish support.
export const planModes = {
  swap: { title: 'Hot Swap', hint: 'swapHint' },
  patch: { title: 'Hot Patch', hint: 'patchHint' },
  reload: { title: 'Hot Reload', hint: 'reloadHint' },
  unchanged: { title: '', hint: 'unchangedHint' },
} as const

export type Plan = {
  status: 'checking' | 'ready' | 'error' | 'queued' | 'applied' | 'verifying'
  operation_id: string
  sections?: string[]
  objects?: Array<{ section: string; name: string; operation: string }>
  mode?: keyof typeof planModes
  disruptive?: boolean
  error_code?: string
  native_generation?: string
  epoch?: string
  rollback_revision?: number | null
}

export type AssignmentPlan = {
  target: BlazeTarget
  plan: Plan
  expiresAt: number
  observeUntil?: number
  appliedRuntime?: { epoch: string; generation: string }
}

const errors: Record<string, string> = {
  profile_uncertain: 'uncertain', profile_recovery_required: 'runtimeRecovery',
  stale_profile: 'stalePlan', profile_conflict: 'stalePlan',
  profile_unavailable: 'nodeUnavailable', profile_rejected: 'runtimeRejected',
  profile_preflight: 'checkRejected', invalid_profile: 'checkRejected',
  profile_restart_required: 'restartRequired', unsupported_mode: 'unsupportedRuntime',
  plan_timeout: 'checkTimeout', status_unknown: 'statusUnknown',
}

export function assignmentError(code?: string | null) {
  return code && Object.prototype.hasOwnProperty.call(errors, code) ? errors[code] : 'planError'
}

export function failedPlan(item: AssignmentPlan, code?: string): AssignmentPlan {
  return { ...item, plan: { ...item.plan, status: 'error', error_code: code } }
}

export function planErrorCode(reason: unknown, submitted = false) {
  const { status, data } = (reason ?? {}) as { status?: number; data?: { detail?: unknown } }
  if (typeof data?.detail === 'string' && assignmentError(data.detail) !== 'planError') return data.detail
  if (status === 409) return 'stale_profile'
  if (submitted && ![400, 401, 403, 404, 422].includes(status ?? 0)) return 'status_unknown'
  return undefined
}

function nativeRuntime(receipt: Plan) {
  const { epoch, native_generation: generation } = receipt
  return typeof epoch === 'string' && epoch.trim() && typeof generation === 'string' && /^[1-9]\d{0,19}$/.test(generation)
    && BigInt(generation) <= 18446744073709551615n ? { epoch, generation } : undefined
}

export function previewReceipt(item: AssignmentPlan, receipt: Plan): AssignmentPlan {
  const { plan, target } = item
  if (!plan.operation_id || receipt.operation_id !== plan.operation_id) return failedPlan(item, 'stale_profile')
  const result = { ...item, plan: receipt }
  if (receipt.status === 'error') return result
  if (receipt.status !== 'ready' || !nativeRuntime(receipt) || typeof receipt.disruptive !== 'boolean'
      || !receipt.mode || !Object.prototype.hasOwnProperty.call(planModes, receipt.mode)) {
    return failedPlan(item, 'unsupported_mode')
  }
  if ((receipt.rollback_revision ?? null) !== (target.restore ? target.rollback_revision : null)) {
    return failedPlan(item, 'stale_profile')
  }
  return result
}

export function confirmRequest(item: AssignmentPlan, revision: number, accepted: boolean, now: number) {
  const { plan, target, expiresAt } = item
  if (plan.status !== 'ready' || now >= expiresAt || (plan.disruptive && !accepted)
      || previewReceipt(item, plan).plan.status !== 'ready') return null
  const request = assignmentRequest(target, revision)
  if (!request) return null
  return { ...request, operation_id: plan.operation_id, confirm_disruption: !!plan.disruptive && accepted }
}

function confirmedRuntime(item: AssignmentPlan, receipt: Plan) {
  const running = nativeRuntime(receipt)
  const checked = nativeRuntime(item.plan)
  if (!running || !checked) return undefined
  const { mode } = item.plan
  if (mode === 'swap' || mode === 'unchanged' || mode === 'patch') {
    if (running.epoch !== checked.epoch) return undefined
    if (mode === 'swap' && BigInt(running.generation) <= BigInt(checked.generation)) return undefined
    if (mode !== 'swap' && running.generation !== checked.generation) return undefined
  }
  return running
}

// An acknowledgement can never turn an operation back into an actionable preview.
export function submittedReceipt(item: AssignmentPlan, receipt: Plan): AssignmentPlan {
  const { plan } = item
  if (!plan.operation_id || receipt.operation_id !== plan.operation_id ||
      !['queued', 'applied', 'error'].includes(receipt.status)) return failedPlan(item, 'status_unknown')
  const appliedRuntime = receipt.status === 'applied' ? confirmedRuntime(item, receipt) : undefined
  if (receipt.status === 'applied' && !appliedRuntime) return failedPlan(item, 'status_unknown')
  return { ...item, plan: { ...plan, status: receipt.status, error_code: receipt.error_code }, appliedRuntime }
}

/**
 * Follow the original operation after a PUT. A network error or a preview
 * that still says ready is not proof of failure, and never re-enables PUT.
 * Only a receipt bound to this operation can establish the final outcome.
 */
export function observeSubmission(item: AssignmentPlan, receipt: Plan | null, now: number): AssignmentPlan {
  const { plan } = item
  if (plan.status === 'applied' || (plan.status === 'error' && plan.error_code !== 'status_unknown')) return item
  if (!plan.operation_id) return failedPlan(item, 'status_unknown')
  const terminal = receipt && observeTerminal(item, receipt)
  if (terminal) return terminal
  if (now >= (item.observeUntil ?? item.expiresAt)) return failedPlan(item, 'status_unknown')
  const queued = plan.status === 'queued' || (receipt && receipt.operation_id === plan.operation_id && receipt.status === 'queued')
  return { ...item, plan: { ...plan, error_code: undefined, status: queued ? 'queued' : 'verifying' } }
}

function observeTerminal(item: AssignmentPlan, receipt: Plan) {
  if (receipt.operation_id !== item.plan.operation_id) return null
  if (receipt.status === 'error') return submittedReceipt(item, receipt)
  if (receipt.status !== 'applied') return null
  const confirmed = submittedReceipt(item, receipt)
  return confirmed.plan.status === 'applied' ? confirmed : null
}

/**
 * Only operations whose PUT was attempted may be continued outside the dialog.
 * A ready (even still valid) preview must never become a resumable write.
 */
export function isUnresolvedAssignment({ plan, observeUntil }: AssignmentPlan): boolean {
  return typeof observeUntil === 'number' && Number.isFinite(observeUntil) &&
    typeof plan.operation_id === 'string' && plan.operation_id.length > 0 &&
    (plan.status === 'queued' || plan.status === 'verifying' ||
      (plan.status === 'error' && plan.error_code === 'status_unknown'))
}

export function previewChangeGroups(plan: Pick<Plan, 'sections' | 'objects'>) {
  const groups = new Map<string, NonNullable<Plan['objects']>>()
  for (const section of Array.isArray(plan.sections) ? plan.sections : []) {
    if (typeof section === 'string' && section && !groups.has(section)) groups.set(section, [])
  }
  for (const change of Array.isArray(plan.objects) ? plan.objects : []) {
    if (!change || typeof change.name !== 'string' || !['added', 'removed', 'changed'].includes(change.operation)) continue
    groups.get(change.section)?.push(change)
  }
  return [...groups].map(([section, objects]) => ({ section, objects }))
}
