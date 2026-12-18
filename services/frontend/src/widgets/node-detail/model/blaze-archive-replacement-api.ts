import { $fetch } from '@/shared/api/http'
import { parseArchiveCatalog, parseReplacement, type BlazeReplacement, type PrepareReplacement } from './blaze-archive-replacement'

export class ReplacementResponseUnknown extends Error {}
type Scope = { base: string; nodeUuid: string }
const operationPath = (base: string) => base + '/replacement'

export async function fetchArchiveReleases(base: string, signal: AbortSignal) {
  const snapshot = parseArchiveCatalog(await $fetch<unknown>(operationPath(base) + '/releases', { signal, retry: 0, timeout: 15000 }))
  if (!snapshot) throw new ReplacementResponseUnknown('Malformed BlazeCore archive catalogue')
  return snapshot
}

export async function fetchReplacement({ base, nodeUuid }: Scope, signal: AbortSignal) {
  const response = await $fetch<unknown>(operationPath(base), { signal, retry: 0, timeout: 10000 })
  if (response === null) return null
  const operation = parseReplacement(response, nodeUuid)
  if (!operation) throw new ReplacementResponseUnknown('Unrecognized BlazeCore replacement receipt')
  return operation
}

async function postReplacement(scope: Scope, path: string, body: Record<string, unknown>) {
  const response = await $fetch.raw<unknown>(path, { method: 'POST', body, retry: 0, timeout: 15000 })
  const operation = parseReplacement(response._data, scope.nodeUuid)
  if (response.status !== 202 || !operation) throw new ReplacementResponseUnknown('BlazeCore replacement was not acknowledged')
  return operation
}

export async function postPrepareReplacement(scope: Scope, body: PrepareReplacement) {
  const op = await postReplacement(scope, operationPath(scope.base), body)
  if (op.release_id !== body.release_id || op.archive_digest !== body.expected_digest || op.base_generation !== body.expected_generation
    || op.base_profile_revision !== body.expected_profile_revision || !['preparing', 'prepared'].includes(op.phase))
    throw new ReplacementResponseUnknown('Preparation receipt did not match the reviewed release or runtime')
  return op
}

export async function postConfirmReplacement(scope: Scope, expected: BlazeReplacement) {
  if (!expected.fingerprint || !expected.activation_ready) throw new ReplacementResponseUnknown('No activation-ready preparation')
  const path = operationPath(scope.base) + '/' + encodeURIComponent(expected.operation_id) + '/confirm'
  const op = await postReplacement(scope, path, { expected_fingerprint: expected.fingerprint, confirm_disruption: true })
  if (op.operation_id !== expected.operation_id || op.fingerprint !== expected.fingerprint || op.phase !== 'confirming')
    throw new ReplacementResponseUnknown('Confirmation receipt did not match the reviewed operation')
  return op
}
