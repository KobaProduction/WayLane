import { runningXrayGeneration, type XrayInstallInput, type XrayInstallReceipt, type XrayRuntimeRead } from '../api/xray-release-install-contract'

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

export function isXrayInstallPending(receipt: XrayInstallReceipt | null) {
  return receipt?.phase === 'preparing' || receipt?.phase === 'prepared' || receipt?.phase === 'confirming'
}
