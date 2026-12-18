import { $fetch } from '@/shared/api/http'
import {
  parseXrayInstallReceipt, parseXrayRuntime, type XrayInstallInput, type XrayInstallReceipt, type XrayInstallScope,
} from './xray-release-install-contract'

const route = (scope: XrayInstallScope) => scope.base + '/release-install'
const readOptions = (signal: AbortSignal) => ({ signal, retry: 0, timeout: 10_000 })

export async function fetchXrayInstall(scope: XrayInstallScope, signal: AbortSignal) {
  const raw = await $fetch<unknown>(route(scope), readOptions(signal))
  if (raw === null) return null
  const receipt = parseXrayInstallReceipt(raw, scope.nodeUuid)
  if (!receipt) throw new Error('Unrecognized Xray release installation receipt')
  return receipt
}

export async function fetchXrayRuntime(scope: XrayInstallScope, signal: AbortSignal) {
  return parseXrayRuntime(await $fetch<unknown>(scope.base, readOptions(signal)))
}

async function postXrayInstall(scope: XrayInstallScope, path: string, body: Record<string, unknown>, signal: AbortSignal) {
  const result = await $fetch.raw<unknown>(path, { method: 'POST', body, ...readOptions(signal) })
  const receipt = parseXrayInstallReceipt(result._data, scope.nodeUuid)
  if (result.status !== 202 || !receipt) throw new Error('Xray release installation was not acknowledged')
  return receipt
}

export function prepareXrayVersion(scope: XrayInstallScope, body: XrayInstallInput, signal: AbortSignal) {
  return postXrayInstall(scope, route(scope), body, signal)
}

export function confirmXrayVersion(scope: XrayInstallScope, candidate: XrayInstallReceipt, signal: AbortSignal) {
  const path = route(scope) + '/' + encodeURIComponent(candidate.operation_id) + '/confirm'
  return postXrayInstall(scope, path, { expected_fingerprint: candidate.fingerprint, confirm_disruption: true }, signal)
}
