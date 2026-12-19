import { useCallback, useEffect, useRef, useState } from 'react'
import { NODE_STATUS_REFRESH_MS, readNodeRegistration, type NodeRegistration, type NodeWssObservation, type NodeWssSummary } from '@/entities/node'
import { backgroundFetch } from '@/shared/api/http'

type View = {
  status: 'loading' | 'ready' | 'missing' | 'failed'
  node?: NodeRegistration
  observations: NodeWssObservation[] | null
  wssCheckedAt: number | null
}
const initial: View = { status: 'loading', observations: null, wssCheckedAt: null }

type ReadScope = { uuid: string; canRead: boolean; canReadWss: boolean }
type ReadFence = { current: AbortController | null }

async function observeConnection(uuid: string, signal: AbortSignal, accept: (rows: NodeWssObservation[]) => void) {
  try {
    const snapshot = await backgroundFetch<NodeWssSummary>('/api/node-registry/analytics/summary', { signal, retry: 0 })
    if (!signal.aborted) accept(snapshot.nodes.filter(row => row.node_uuid === uuid))
  } catch { /* Missing observation is unknown, not offline. */ }
}

async function receiveRegistration(scope: ReadScope, signal: AbortSignal, accept: (next: View) => void) {
  const { uuid, canReadWss } = scope
  try {
    const node = await readNodeRegistration(uuid, signal)
    if (signal.aborted) return
    if (!node) return accept({ ...initial, status: 'missing' })
    const ready: View = { ...initial, status: 'ready', node }
    accept(ready)
    if (canReadWss) await observeConnection(uuid, signal, observations => accept({ ...ready, observations, wssCheckedAt: Date.now() }))
  } catch {
    if (!signal.aborted) accept({ ...initial, status: 'failed' })
  }
}

async function refreshRegistration(scope: ReadScope, fence: ReadFence, accept: (next: View) => void) {
  if (!scope.canRead || !scope.uuid) return
  fence.current?.abort()
  const controller = new AbortController()
  fence.current = controller
  try { await receiveRegistration(scope, controller.signal, accept) }
  finally { if (fence.current === controller) fence.current = null }
}

function useRegistrationRefresh(canRead: boolean, canReadWss: boolean, refresh: () => Promise<void>, fence: ReadFence) {
  useEffect(() => {
    if (!canRead) return
    const notify = () => { void refresh() }
    const timer = canReadWss ? window.setInterval(() => {
      if (document.visibilityState === 'visible') notify()
    }, NODE_STATUS_REFRESH_MS) : null
    notify()
    window.addEventListener('waylane:nodes-refresh', notify)
    return () => {
      fence.current?.abort()
      if (timer !== null) window.clearInterval(timer)
      window.removeEventListener('waylane:nodes-refresh', notify)
    }
  }, [canRead, canReadWss, refresh, fence])
}

export function useNodeRegistration(uuid: string, canRead: boolean, canReadWss: boolean) {
  const [view, setView] = useState(initial)
  const fence = useRef<AbortController | null>(null)
  const refresh = useCallback(() => refreshRegistration({ uuid, canRead, canReadWss }, fence, setView), [uuid, canRead, canReadWss])
  useRegistrationRefresh(canRead, canReadWss, refresh, fence)
  return { ...view, node: canRead && view.node?.node_uuid === uuid ? view.node : undefined,
    observations: canReadWss ? view.observations : null, wssCheckedAt: canReadWss ? view.wssCheckedAt : null, refresh }
}
