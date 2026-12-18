import { useCallback, useEffect, useRef, useState } from 'react'
import { $fetch } from '@/shared/api/http'
import { NODE_EVENT_LIMIT, type NodeControlEvent } from '@/entities/node-event'

type Snapshot = { events: NodeControlEvent[]; fetchedAt: number }
type ReadState = { node: string; phase: 'loading' | 'ready' | 'error'; snapshot: Snapshot | null }

async function readEvents(node: string): Promise<Snapshot> {
  const result = await $fetch<{ node_uuid: string; events: NodeControlEvent[] }>(
    '/api/node-registry/nodes/' + encodeURIComponent(node) + '/events', { query: { limit: NODE_EVENT_LIMIT } },
  )
  if (result.node_uuid !== node || !Array.isArray(result.events) || result.events.length > NODE_EVENT_LIMIT) {
    throw new Error('Invalid bounded event response')
  }
  return { events: result.events, fetchedAt: Date.now() }
}

function loadingEvents(node: string, previous: ReadState): ReadState {
  return { node, phase: 'loading', snapshot: previous.node === node ? previous.snapshot : null }
}

function startEventRead(
  node: string, requestId: { current: number }, setRead: (updater: (previous: ReadState) => ReadState) => void,
) {
  const ticket = ++requestId.current
  const current = () => ticket === requestId.current
  setRead(previous => loadingEvents(node, previous))
  return readEvents(node).then(snapshot => {
    if (current()) setRead(() => ({ node, phase: 'ready', snapshot }))
  }).catch(() => {
    if (current()) setRead(previous => ({ ...previous, phase: 'error' }))
  })
}

export function useNodeEventSnapshot(allowed: boolean, node: string) {
  const [read, setRead] = useState<ReadState>({ node: '', phase: 'loading', snapshot: null })
  const requestId = useRef(0)
  const refresh = useCallback(() => {
    if (allowed && node) return startEventRead(node, requestId, setRead)
  }, [allowed, node])
  useEffect(() => {
    void refresh()
    return () => { requestId.current += 1 }
  }, [refresh])
  const active = allowed && node && read.node === node ? read : null
  return { snapshot: active?.snapshot ?? null, phase: active?.phase ?? 'loading', refresh }
}
