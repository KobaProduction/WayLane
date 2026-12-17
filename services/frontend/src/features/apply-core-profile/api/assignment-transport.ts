import { $fetch } from '@/shared/api/http'
import type { confirmRequest, Plan } from '../model/assignment-receipt'
import type { assignmentRequest } from '../model/assignment-target'

type PrepareAssignment = NonNullable<ReturnType<typeof assignmentRequest>> & { rollback_revision?: number | null }
type ConfirmAssignment = NonNullable<ReturnType<typeof confirmRequest>>

export function requestPlan(url: string, body: PrepareAssignment) {
  return $fetch<Plan>(url + '/apply-plan', { method: 'POST', retry: 0, timeout: 15000, body })
}

export function readPlan(url: string, operation: string) {
  return $fetch<Plan>(url + '/apply-plan/' + encodeURIComponent(operation), { retry: 0, timeout: 10000 })
}

export function submitPlan(url: string, body: ConfirmAssignment) {
  return $fetch(url + '/assign', { method: 'PUT', retry: 0, timeout: 15000, body })
}
