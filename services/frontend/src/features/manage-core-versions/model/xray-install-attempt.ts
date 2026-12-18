import { confirmXrayVersion, fetchXrayInstall, fetchXrayRuntime, prepareXrayVersion } from '../api/xray-release-install'
import { runningXrayGeneration, type XrayInstallReceipt, type XrayInstallScope } from '../api/xray-release-install-contract'
import { confirmableXrayInstall, confirmXrayAck, finishedXrayInstall, isXrayInstallPending, sameXrayOperation, selectionAck,
  type XrayInstallChoice, type XrayVersionRead,
} from './xray-install-evidence'
import type { CoreInstallStatus } from './core-versions'

export type XrayInstallIntent = {
  scope: XrayInstallScope; choice: XrayInstallChoice; signal: AbortSignal; permits: () => boolean
  accept: (read: XrayVersionRead) => void; sent: boolean
}

export async function readXrayVersion(scope: XrayInstallScope, signal: AbortSignal): Promise<XrayVersionRead> {
  const [receipt, runtime] = await Promise.all([fetchXrayInstall(scope, signal), fetchXrayRuntime(scope, signal)])
  return { receipt, runtime }
}

const delay = () => new Promise(resolve => setTimeout(resolve, 2_000))
const changed = () => Object.assign(new Error('The Xray install scope changed'), { status: 409 })

function assertIntent(intent: XrayInstallIntent) {
  if (intent.signal.aborted || !intent.permits()) throw changed()
}

async function observePrepared(intent: XrayInstallIntent, ack: XrayInstallReceipt, deadline: number) {
  while (Date.now() < deadline) {
    await delay()
    assertIntent(intent)
    const receipt = await fetchXrayInstall(intent.scope, intent.signal)
    if (!receipt || !sameXrayOperation(ack, receipt)) throw changed()
    if (receipt.phase !== 'preparing') return receipt
  }
  return null
}

function baselineStillSafe(baseline: XrayVersionRead, choice: XrayInstallChoice) {
  const { receipt, runtime } = baseline
  return (receipt?.operation_id ?? null) === choice.previousId && runningXrayGeneration(runtime, choice.input.expected_generation)
    && !isXrayInstallPending(receipt) && receipt?.phase !== 'rollback_unknown'
}

async function prepare(intent: XrayInstallIntent) {
  assertIntent(intent)
  const { scope, signal, choice } = intent
  const baseline = await readXrayVersion(scope, signal)
  if (!baselineStillSafe(baseline, choice)) throw changed()
  assertIntent(intent)
  const ack = await prepareXrayVersion(scope, choice.input, signal)
  if (!selectionAck(ack, choice)) throw new Error('Unmatched Xray preparation acknowledgement')
  intent.accept({ ...baseline, receipt: ack })
  return ack
}

async function dispatchOnce(intent: XrayInstallIntent, ack: XrayInstallReceipt, prepared: XrayInstallReceipt) {
  const { scope, signal } = intent
  const fresh = await readXrayVersion(scope, signal)
  assertIntent(intent)
  const { receipt, runtime } = fresh
  if (intent.sent || !receipt || receipt.fingerprint !== prepared.fingerprint || !confirmableXrayInstall(ack, receipt, runtime)) throw changed()
  intent.sent = true
  const queued = await confirmXrayVersion(scope, receipt, signal)
  if (!confirmXrayAck(receipt, queued)) throw new Error('Unmatched Xray confirmation receipt')
  intent.accept({ ...fresh, receipt: queued })
  return queued
}

function terminalOutcome(read: XrayVersionRead): CoreInstallStatus | null {
  const phase = read.receipt?.phase
  if (phase === 'rolled_back' || phase === 'failed' || phase === 'expired') return 'failed'
  if (phase === 'rollback_unknown') return 'unknown'
  if (phase === 'running' && !finishedXrayInstall(read.receipt, read.runtime)) return 'unknown'
  return null
}

async function observeConfirmed(intent: XrayInstallIntent, expected: XrayInstallReceipt, deadline: number): Promise<CoreInstallStatus | null> {
  while (Date.now() < deadline) {
    await delay()
    assertIntent(intent)
    const read = await readXrayVersion(intent.scope, intent.signal)
    if (!read.receipt || !sameXrayOperation(expected, read.receipt) || expected.fingerprint !== read.receipt.fingerprint) return 'unknown'
    intent.accept(read)
    if (finishedXrayInstall(read.receipt, read.runtime)) return null
    if (read.receipt.phase !== 'confirming' && read.receipt.phase !== 'running') return terminalOutcome(read) ?? 'unknown'
  }
  return 'unknown'
}

export async function attemptXrayInstall(intent: XrayInstallIntent): Promise<CoreInstallStatus | null> {
  const ack = await prepare(intent)
  const deadline = Math.min(Date.now() + 45_000, Date.parse(ack.expires_at))
  const prepared = await observePrepared(intent, ack, deadline)
  if (!prepared) return 'unknown'
  if (prepared.phase !== 'prepared') return prepared.phase === 'rollback_unknown' ? 'unknown' : 'failed'
  if (!prepared.activation_ready || Date.now() >= deadline) return 'failed'
  const queued = await dispatchOnce(intent, ack, prepared)
  return observeConfirmed(intent, queued, deadline)
}
