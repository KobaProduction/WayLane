import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getAuthToken } from '@/shared/lib/authStorage'
import type { XrayInstallScope } from '../api/xray-release-install-contract'
import { attemptXrayInstall, readXrayVersion, type XrayInstallIntent } from './xray-install-attempt'
import { classifyXrayInstallError, type XrayInstallChoice, type XrayVersionRead, xrayVersionEvidence } from './xray-install-evidence'
import type { CoreInstallStatus } from './core-versions'

type Binding = { id: string; version: string; revision: string }
type Context = { scope: XrayInstallScope; actor: number | null; canInstall: boolean; selection: Binding | null }
type Read = XrayVersionRead & { last: string | null; loading: boolean; failed: boolean }
type State = { read: Read; busy: boolean; outcome: CoreInstallStatus | null }
type SetState = (change: (current: State) => State) => void
type Fence = {
  live: boolean; read: AbortController | null; attempt: AbortController | null; uncertain: XrayInstallChoice | null
}
const initial: State = {
  read: { receipt: null, runtime: null, last: null, loading: true, failed: false }, busy: false, outcome: null,
}

function acceptRead(state: State, next: XrayVersionRead): State {
  const last = xrayVersionEvidence(next, state.read.last, state.busy)?.version ?? null
  return { ...state, read: { ...next, last, loading: false, failed: false } }
}

function readResolvesUncertainty(fence: Fence, read: XrayVersionRead) {
  const { receipt } = read
  const choice = fence.uncertain
  if (!choice) return true
  return receipt !== null && receipt.operation_id !== choice.previousId && receipt.release_id === choice.input.release_id
    && receipt.base_generation === choice.input.expected_generation && receipt.version === choice.version
}

function acceptRefresh(fence: Fence, next: XrayVersionRead, setState: SetState) {
  const resolved = readResolvesUncertainty(fence, next)
  if (resolved) fence.uncertain = null
  setState(old => acceptRead({ ...old, outcome: resolved ? null : 'unknown' }, next))
}

async function refreshXray(fence: Fence, scope: XrayInstallScope, setState: SetState) {
  if (!fence.live || fence.attempt) return
  fence.read?.abort()
  const controller = new AbortController()
  fence.read = controller
  setState(old => ({ ...old, read: { ...old.read, loading: true } }))
  try {
    const next = await readXrayVersion(scope, controller.signal)
    if (!controller.signal.aborted) acceptRefresh(fence, next, setState)
  } catch {
    if (!controller.signal.aborted) setState(old => ({ ...old, read: { ...old.read, loading: false, failed: true } }))
  } finally { if (fence.read === controller) fence.read = null }
}

function sameSelection(snapshot: Binding, context: Context) {
  const value = context.selection
  return value?.id === snapshot.id && value.version === snapshot.version && value.revision === snapshot.revision
}

function stillSameContext(start: Context, now: Context) {
  return now.canInstall && now.actor === start.actor && now.scope.base === start.scope.base
    && now.scope.nodeUuid === start.scope.nodeUuid && !!start.selection && sameSelection(start.selection, now)
}

function matchesChoice(choice: XrayInstallChoice, binding: Binding) {
  return choice.input.release_id === binding.id && choice.version === binding.version && choice.input.catalog_revision === binding.revision
}

function bindXrayAttempt(fence: Fence, choice: XrayInstallChoice, current: () => Context, setState: SetState) {
  const start = current()
  const token = getAuthToken()
  if (!fence.live || fence.attempt || fence.read || fence.uncertain || !token || !start.actor || !start.canInstall || !start.selection) return null
  if (!matchesChoice(choice, start.selection)) return null
  const hash = window.location.hash
  const controller = new AbortController()
  fence.attempt = controller
  const permits = () => fence.live && !controller.signal.aborted && window.location.hash === hash
    && getAuthToken() === token && stillSameContext(start, current())
  const accept = (value: XrayVersionRead) => { if (permits()) setState(old => acceptRead(old, value)) }
  const intent: XrayInstallIntent = { scope: start.scope, choice, signal: controller.signal, permits, accept, sent: false }
  return { controller, intent }
}

function settleAttempt(fence: Fence, intent: XrayInstallIntent, outcome: CoreInstallStatus | null, setState: SetState) {
  if (outcome === 'unknown') fence.uncertain = intent.choice
  if (intent.permits()) setState(old => ({ ...old, outcome }))
}

async function runAttempt(fence: Fence, choice: XrayInstallChoice, current: () => Context, setState: SetState) {
  const bound = bindXrayAttempt(fence, choice, current, setState)
  if (!bound) return
  const { controller, intent } = bound
  setState(old => ({ ...old, busy: true, outcome: 'waiting' }))
  try {
    settleAttempt(fence, intent, await attemptXrayInstall(intent), setState)
  } catch (reason) {
    settleAttempt(fence, intent, classifyXrayInstallError(reason), setState)
  } finally {
    if (fence.attempt === controller) fence.attempt = null
    if (fence.live) setState(old => ({ ...old, busy: false }))
  }
}

function useInstallScope(fence: Fence, refresh: () => Promise<void>) {
  useEffect(() => {
    const stop = () => { fence.read?.abort(); fence.attempt?.abort() }
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === 'token') stop() }
    fence.live = true
    void refresh()
    window.addEventListener('storage', onStorage)
    window.addEventListener('pagehide', stop)
    return () => {
      fence.live = false
      stop()
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pagehide', stop)
    }
  }, [fence, refresh])
}

export function useXrayVersionInstall(context: Context) {
  const [state, setState] = useState(initial)
  const latest = useRef(context)
  const fence = useRef<Fence>({ live: false, read: null, attempt: null, uncertain: null }).current
  const { base, nodeUuid } = context.scope
  const refresh = useCallback(() => refreshXray(fence, { base, nodeUuid }, setState), [fence, base, nodeUuid])
  useLayoutEffect(() => { latest.current = context }, [context])
  useInstallScope(fence, refresh)
  const install = (choice: XrayInstallChoice) => { void runAttempt(fence, choice, () => latest.current, setState) }
  const evidence = xrayVersionEvidence(state.read.failed ? { receipt: null, runtime: null } : state.read, state.read.last, state.busy)
  return { ...state, refresh, install, evidence }
}
