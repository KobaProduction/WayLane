import { needsXrayObservation, positiveSafeInteger, type XrayDeployment, type XrayDeployIntent } from './xray-assignment-contract'

export type Deployments = Record<string, XrayDeployment | undefined>
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function pendingScope(actor: string, coreId: number) {
  return 'waylane/xray-apply/v1/' + encodeURIComponent(actor) + '/' + coreId + '/'
}

function restorePin(key: string, raw: string | null, scope: string, coreId: number): XrayDeployment | null {
  const nodeUuid = key.slice(scope.length)
  if (!raw || raw.length > 200 || !uuid.test(nodeUuid)) return null
  const { operationId, revision, generation } = JSON.parse(raw) as Record<string, unknown>
  if (typeof operationId !== 'string' || !uuid.test(operationId)) return null
  if (!positiveSafeInteger(revision) || !positiveSafeInteger(generation) || generation >= Number.MAX_SAFE_INTEGER) return null
  const intent = { nodeUuid, coreId, revision, generation, intendedGeneration: generation + 1, displayName: nodeUuid }
  return { intent, operationId, status: 'verifying' }
}

function readScopedPin(key: string, scope: string, coreId: number) {
  const nodeUuid = key.slice(scope.length)
  if (!uuid.test(nodeUuid)) return null
  try {
    const restored = restorePin(key, localStorage.getItem(key), scope, coreId)
    if (restored) return restored
  } catch { /* Hold a damaged pin closed; it may already have been sent. */ }
  const intent = { nodeUuid, coreId, revision: 0, generation: 0, intendedGeneration: 0, displayName: nodeUuid }
  return { intent, operationId: '', status: 'invalidPin' } as const
}

export function readPending(scope: string, coreId: number): Deployments {
  const pins: Deployments = {}
  if (!scope) return pins
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(scope)) continue
      const pin = readScopedPin(key, scope, coreId)
      if (pin) pins[pin.intent.nodeUuid] = pin
    }
  } catch { /* An unavailable store cannot start a new deployment either. */ }
  return pins
}

async function withPinLock<T>(key: string, unavailable: T, perform: () => T): Promise<T> {
  try {
    if (!globalThis.navigator?.locks) return unavailable
    return await navigator.locks.request('xray-editor:' + key, { mode: 'exclusive' }, perform)
  } catch { return unavailable }
}

export function reservePin(scope: string, intent: XrayDeployIntent) {
  return withPinLock<XrayDeployment | null>(scope + intent.nodeUuid, null, () => storeNewPin(scope, intent))
}

function storeNewPin(scope: string, intent: XrayDeployIntent): XrayDeployment | null {
  const key = scope + intent.nodeUuid
  try {
    if (!scope || !uuid.test(intent.nodeUuid) || localStorage.getItem(key) !== null) return null
    const operationId = crypto.randomUUID()
    const value = JSON.stringify({ operationId, revision: intent.revision, generation: intent.generation })
    localStorage.setItem(key, value)
    return localStorage.getItem(key) === value ? { intent, operationId, status: 'verifying' } : null
  } catch { return null }
}

export async function clearTerminalPin(scope: string, pin: XrayDeployment) {
  if (!scope || !pin.operationId || needsXrayObservation(pin)) return
  const key = scope + pin.intent.nodeUuid
  await withPinLock(key, undefined, () => removeMatchingPin(key, pin.operationId))
}

function removeMatchingPin(key: string, operationId: string) {
  try {
    const raw = localStorage.getItem(key)
    if (raw && JSON.parse(raw).operationId === operationId) localStorage.removeItem(key)
  } catch { /* Leave uncertain metadata in place; never resend or clear another attempt. */ }
}
