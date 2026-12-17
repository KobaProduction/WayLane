export interface XrayAssignmentTarget {
  node_uuid: string
  display_name: string
  registration_status: string
  runtime_status: string
  generation: number
  applied_generation: number
  apply_available?: boolean
}

export interface XrayAssignmentsInput {
  coreId: number
  revision: number | null
  actorScope?: string
  canApply: boolean
  blocked: boolean
}

export interface XrayDeployIntent {
  coreId: number
  nodeUuid: string
  displayName: string
  generation: number
  revision: number
  intendedGeneration: number
}

export type XrayDeployStatus = 'queued' | 'verifying' | 'applied' | 'superseded' | 'rejected' | 'failed' | 'notSent' | 'invalidPin' | 'unmatched'
export type XrayDeployment = { intent: XrayDeployIntent; operationId: string; status: XrayDeployStatus }

export interface XrayRuntimeObservation {
  matched?: boolean
  operation_id?: string
  saved_revision?: number
  node_uuid?: string
  source_core_id?: number | null
  action?: string
  generation?: number
  applied_generation?: number
  runtime_status?: string
}

export function positiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function prepareXrayIntent(input: XrayAssignmentsInput, row: XrayAssignmentTarget): XrayDeployIntent | null {
  const { coreId, revision, blocked, canApply } = input
  const { node_uuid, display_name, generation } = row
  if (blocked || !canApply || !positiveSafeInteger(coreId) || !positiveSafeInteger(revision)) return null
  if (!eligibleXrayTarget(row)) return null
  return { coreId, nodeUuid: node_uuid, displayName: display_name, generation, revision, intendedGeneration: generation + 1 }
}

function eligibleXrayTarget(row: XrayAssignmentTarget) {
  const { node_uuid, generation, applied_generation, registration_status, runtime_status, apply_available } = row
  const hasIdentity = typeof node_uuid === 'string' && node_uuid.trim() !== ''
  const settled = positiveSafeInteger(generation) && generation < Number.MAX_SAFE_INTEGER && applied_generation === generation
  return hasIdentity && settled && registration_status === 'approved' && runtime_status === 'running' && apply_available === true
}

export function isXrayIntentCurrent(intent: XrayDeployIntent, input: XrayAssignmentsInput, rows: XrayAssignmentTarget[]) {
  const row = rows.find(candidate => candidate.node_uuid === intent.nodeUuid)
  const current = row && prepareXrayIntent(input, row)
  return Boolean(current && current.coreId === intent.coreId && current.revision === intent.revision && current.generation === intent.generation)
}

export function needsXrayObservation(state?: XrayDeployment) {
  return state?.status === 'queued' || state?.status === 'verifying' || state?.status === 'unmatched'
}

export function blocksXrayDeployment(state?: XrayDeployment) {
  return needsXrayObservation(state) || state?.status === 'invalidPin' || state?.status === 'notSent'
}

export function classifyXrayAcknowledgement(response: unknown, operationId: string): XrayDeployStatus {
  if (!response || typeof response !== 'object') return 'verifying'
  const { status, queued_nodes, operation_id } = response as Record<string, unknown>
  return status === 'queued' && queued_nodes === 1 && operation_id === operationId ? 'queued' : 'verifying'
}

function isObservedAction(action: unknown) {
  return typeof action === 'string' && ['deploy', 'restart', 'reconfigure', 'stop'].includes(action)
}

function observedIntendedDeployment(intent: XrayDeployIntent, current: XrayRuntimeObservation): XrayDeployStatus | null {
  const { source_core_id, action, runtime_status, applied_generation } = current
  if ((source_core_id !== null && !positiveSafeInteger(source_core_id)) || !isObservedAction(action)) return null
  if (source_core_id !== intent.coreId || action !== 'deploy') return 'superseded'
  if (runtime_status === 'error') return 'failed'
  if (runtime_status === 'running' && applied_generation === intent.intendedGeneration) return 'applied'
  if (runtime_status === 'pending') return 'queued'
  return null
}

export function reconcileXrayDeployment(current: XrayDeployment, receipt: XrayRuntimeObservation | null): XrayDeployment {
  if (!needsXrayObservation(current) || !receipt) return current
  if (receipt.matched === false) return { ...current, status: 'unmatched' }
  if (!positiveSafeInteger(receipt.generation)) return current
  const { intent } = current
  if (receipt.matched !== true || receipt.operation_id !== current.operationId) return current
  if (receipt.saved_revision !== intent.revision || receipt.node_uuid !== intent.nodeUuid) return current
  if (receipt.generation < intent.intendedGeneration) return current
  if (receipt.generation > intent.intendedGeneration) return { ...current, status: 'superseded' }
  const status = observedIntendedDeployment(intent, receipt)
  return status ? { ...current, status } : current
}
