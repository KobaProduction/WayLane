import { $fetch } from '@/shared/api/http'
import type { XrayAssignmentTarget, XrayDeployment, XrayRuntimeObservation } from '../model/xray-assignment-contract'

export function readXrayAssignments(coreId: number, signal: AbortSignal) {
  return $fetch<{ assignments: XrayAssignmentTarget[] }>(`/api/node-registry/cores/${coreId}/assignments`, { signal, retry: 0 })
}

function targetRequest(pin: XrayDeployment) {
  const { coreId, nodeUuid, generation, revision } = pin.intent
  const path = `/api/core/${coreId}/assignments/${encodeURIComponent(nodeUuid)}/apply`
  return { path, query: { expected_generation: generation, expected_revision: revision, operation_id: pin.operationId } }
}

export function applySavedXrayRevision(pin: XrayDeployment) {
  const { path, query } = targetRequest(pin)
  return $fetch<{ status: string; queued_nodes: number; operation_id: string }>(path,
    { method: 'POST', query, retry: 0, timeout: 15000 })
}

export function readXrayDeployment(pin: XrayDeployment) {
  const { path, query } = targetRequest(pin)
  return $fetch<XrayRuntimeObservation>(path + '/receipt', { query, retry: 0, timeout: 10000 })
}
