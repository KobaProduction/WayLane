import { runningXrayGeneration, type XrayInstallInput, type XrayInstallReceipt, type XrayRuntimeRead } from '../api/xray-release-install-contract'
import type { CoreInstallStatus, CoreVersionEvidence } from './core-versions'

export type XrayInstallChoice = { input: XrayInstallInput; version: string; previousId: string | null }
export type XrayVersionRead = { receipt: XrayInstallReceipt | null; runtime: XrayRuntimeRead | null }

export function selectionAck(value: XrayInstallReceipt, choice: XrayInstallChoice): boolean {
  const { input, version, previousId } = choice
  return value.phase === 'preparing' && !value.activation_ready && value.operation_id !== previousId
    && value.release_id === input.release_id && value.version === version
    && value.base_generation === input.expected_generation && Date.parse(value.expires_at) > Date.now()
}

export function sameXrayOperation(initial: XrayInstallReceipt, latest: XrayInstallReceipt) {
  return latest.node_uuid === initial.node_uuid && latest.operation_id === initial.operation_id && latest.release_id === initial.release_id
    && latest.version === initial.version && latest.base_generation === initial.base_generation && latest.expires_at === initial.expires_at
}

export function confirmableXrayInstall(ack: XrayInstallReceipt, current: XrayInstallReceipt, runtime: XrayRuntimeRead | null): boolean {
  return sameXrayOperation(ack, current) && current.phase === 'prepared' && current.activation_ready && current.fingerprint !== ack.fingerprint
    && Date.parse(current.expires_at) > Date.now() && runningXrayGeneration(runtime, current.base_generation)
}

export function confirmXrayAck(expected: XrayInstallReceipt, actual: XrayInstallReceipt): boolean {
  return sameXrayOperation(expected, actual) && actual.fingerprint === expected.fingerprint && actual.phase === 'confirming'
}

function measuredXrayInstall(receipt: XrayInstallReceipt | null) {
  if (receipt?.phase !== 'running' || receipt.result_version !== receipt.version || receipt.result_generation === null) return null
  return receipt.result_generation > receipt.base_generation
    ? { version: receipt.result_version, generation: receipt.result_generation } : null
}

export function finishedXrayInstall(receipt: XrayInstallReceipt | null, runtime: XrayRuntimeRead | null): string | null {
  const measured = measuredXrayInstall(receipt)
  if (!receipt || !measured || receipt.active_version !== measured.version || receipt.active_generation !== measured.generation) return null
  return runningXrayGeneration(runtime, measured.generation) ? measured.version : null
}

export function hasEarlierMeasuredXrayVersion({ receipt, runtime }: XrayVersionRead): boolean {
  const measured = measuredXrayInstall(receipt)
  return measured !== null && runtime !== null && runtime.generation > measured.generation
}

export function isXrayInstallPending(receipt: XrayInstallReceipt | null) {
  return receipt?.phase === 'preparing' || receipt?.phase === 'prepared' || receipt?.phase === 'confirming'
}

export function xrayVersionEvidence(read: XrayVersionRead, last: string | null, waiting: boolean): CoreVersionEvidence | null {
  const { receipt, runtime } = read
  const installed = finishedXrayInstall(receipt, runtime)
  if (installed) return { version: installed, current: true }
  if (receipt?.phase !== 'running' && receipt?.active_version && receipt.active_generation != null
    && runningXrayGeneration(runtime, receipt.active_generation)) {
    return { version: receipt.active_version, current: !waiting && receipt.phase !== 'confirming' && receipt.phase !== 'rollback_unknown' }
  }
  const previous = measuredXrayInstall(receipt)?.version ?? last
  return previous ? { version: previous, current: false } : null
}

export function classifyXrayInstallError(reason: unknown): CoreInstallStatus {
  const status = reason && typeof reason === 'object' && 'status' in reason ? reason.status : null
  if (status === 409 || status === 410) return 'stale'
  return typeof status !== 'number' || status >= 500 || status === 408 ? 'unknown' : 'failed'
}
