import { $fetch } from '@/shared/api/http'
import { parseArchiveCatalog, parseReplacement, type BlazeReplacement, type PrepareReplacement } from './blaze-archive-replacement'
import { installBaseline, sameInstallOperation } from './blaze-archive-install-intent'
import type { Access, Lifecycle, Profile } from './blaze-node-profile'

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

async function postReplacement(scope: Scope, path: string, body: Record<string, unknown>, signal: AbortSignal) {
  const response = await $fetch.raw<unknown>(path, { method: 'POST', body, signal, retry: 0, timeout: 15000 })
  const operation = parseReplacement(response._data, scope.nodeUuid)
  if (response.status !== 202 || !operation) throw new ReplacementResponseUnknown('BlazeCore replacement was not acknowledged')
  return operation
}

export async function postPrepareReplacement(scope: Scope, body: PrepareReplacement, signal: AbortSignal) {
  const op = await postReplacement(scope, operationPath(scope.base), body, signal)
  if (op.release_id !== body.release_id || op.archive_digest !== body.expected_digest || op.base_generation !== body.expected_generation
    || op.base_profile_revision !== body.expected_profile_revision || op.phase !== 'preparing')
    throw new ReplacementResponseUnknown('Preparation receipt did not match the reviewed release or runtime')
  return op
}

export async function postConfirmReplacement(scope: Scope, expected: BlazeReplacement, signal: AbortSignal) {
  if (!expected.fingerprint || !expected.activation_ready) throw new ReplacementResponseUnknown('No activation-ready preparation')
  const path = operationPath(scope.base) + '/' + encodeURIComponent(expected.operation_id) + '/confirm'
  const op = await postReplacement(scope, path, { expected_fingerprint: expected.fingerprint, confirm_disruption: true }, signal)
  if (!sameInstallOperation(expected, op) || op.fingerprint !== expected.fingerprint || op.phase !== 'confirming')
    throw new ReplacementResponseUnknown('Confirmation receipt did not match the reviewed operation')
  return op
}

export async function fetchInstallBaseline(base: string, signal: AbortSignal) {
  const options = { signal, retry: 0, timeout: 10000 }
  const [runtime, profile, access] = await Promise.all([
    $fetch<Lifecycle>(base, options),
    $fetch<Profile>(base + '/profile', options),
    $fetch<Access>(base + '/access', options),
  ])
  return installBaseline(runtime, profile, access)
}
