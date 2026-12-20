import { releaseKeys } from '@/entities/core-release'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { readNodeRegistration, useNodePresence, type NodeRegistration } from '@/entities/node'

type View = { status: 'loading' | 'ready' | 'missing' | 'failed'; node?: NodeRegistration }
const initial: View = { status: 'loading' }
type ReadScope = { uuid: string; canRead: boolean }
type ReadFence = { current: AbortController | null }

async function receiveRegistration(scope: ReadScope, signal: AbortSignal, accept: (next: View) => void) {
  const { uuid } = scope
  try {
    const node = await readNodeRegistration(uuid, signal)
    if (signal.aborted) return
    if (!node) return accept({ ...initial, status: 'missing' })
    accept({ status: 'ready', node })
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

function useRegistrationRefresh(canRead: boolean, refresh: () => Promise<void>, fence: ReadFence) {
  useEffect(() => {
    if (!canRead) return
    const notify = () => { void refresh() }
    notify()
    window.addEventListener('waylane:nodes-refresh', notify)
    return () => {
      fence.current?.abort()
      window.removeEventListener('waylane:nodes-refresh', notify)
    }
  }, [canRead, refresh, fence])
}

export function useNodeRegistration(uuid: string, canRead: boolean, canReadWss: boolean) {
  const [view, setView] = useState(initial)
  const fence = useRef<AbortController | null>(null)
  const refresh = useCallback(() => refreshRegistration({ uuid, canRead }, fence, setView), [uuid, canRead])
  useRegistrationRefresh(canRead, refresh, fence)
  const apply = useCallback((nodes: NodeRegistration[]) => {
    const node = nodes.find(row => row.node_uuid === uuid)
    setView(node ? { status: 'ready', node } : { status: 'missing' })
  }, [uuid])
  const node = canRead && view.node?.node_uuid === uuid ? view.node : undefined
  const client = useQueryClient()
  const refreshCatalog = useCallback((engine: string) => {
    void client.invalidateQueries({ queryKey: releaseKeys.catalog(uuid, engine) })
  }, [client, uuid])
  const { observations, checkedAt } = useNodePresence(!!node && canReadWss, apply, uuid, refreshCatalog)
  return { ...view, node, observations, wssCheckedAt: checkedAt, refresh }
}
