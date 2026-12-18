import { useCallback, useEffect, useRef, useState } from 'react'
import type { NodeRegistration } from '@/entities/node'
import { $fetch } from '@/shared/api/http'
import type { Access, Lifecycle, Profile } from './blaze-node-profile'
import type { BlazeArchiveTarget } from './use-blaze-archive-replacement'

type Read = Pick<BlazeArchiveTarget, 'lifecycle' | 'profile' | 'access' | 'busy' | 'error'>
const initial: Read = { lifecycle: null, profile: null, access: null, busy: true, error: false }

async function readVersionTarget(base: string, signal: AbortSignal) {
  const options = { signal, retry: 0, timeout: 10_000 }
  const [lifecycle, profile, access] = await Promise.all([
    $fetch<Lifecycle>(base, options),
    $fetch<Profile>(base + '/profile', options).catch(() => null),
    $fetch<Access>(base + '/access', options).catch(() => null),
  ])
  return { lifecycle, profile, access }
}

type Request = { current: AbortController | null }

async function refreshTarget(base: string, request: Request, setRead: (next: Read | ((old: Read) => Read)) => void) {
  request.current?.abort()
  const controller = new AbortController()
  request.current = controller
  setRead(old => ({ ...old, busy: true }))
  try {
    const next = await readVersionTarget(base, controller.signal)
    if (!controller.signal.aborted) setRead({ ...next, busy: false, error: false })
  } catch {
    if (!controller.signal.aborted) setRead(old => ({ ...old, busy: false, error: true }))
  } finally { if (request.current === controller) request.current = null }
}

export function useBlazeVersionTarget(node: NodeRegistration, canManage: boolean, unresolved: BlazeArchiveTarget['unresolved']): BlazeArchiveTarget {
  const base = '/api/node-registry/nodes/' + encodeURIComponent(node.node_uuid) + '/blazecore'
  const [state, setRead] = useState(initial)
  const request = useRef<AbortController | null>(null)
  const refresh = useCallback(() => refreshTarget(base, request, setRead), [base])
  useEffect(() => {
    void refresh()
    return () => request.current?.abort()
  }, [refresh])
  return { ...state, base, node, canManage, unresolved, refresh }
}
