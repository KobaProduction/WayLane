import type { TFunction } from 'i18next'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { $fetch } from '@/shared/api/http'
import { useAdmin, hasPermission } from '@/entities/administrator'
import { eventSourceNode } from './node-event-source'
import { NODE_EVENT_LIMIT, eventCategory, eventCoreName, matchesEventCategory, nodeEventPage, type NodeControlEvent } from '@/entities/node-event'

type RegisteredNode = {
  node_uuid: string
  display_name: string
  status: string
  last_seen_at?: string | null
}
type NodeEvent = NodeControlEvent

function useNodesForEvents(allowed: boolean, t: TFunction) {
  const [nodes, setNodes] = useState<RegisteredNode[]>([])
  const [nodesLoaded, setNodesLoaded] = useState(false)
  const [nodeReload, setNodeReload] = useState(0)
  const [nodeError, setNodeError] = useState('')
  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    setNodesLoaded(false)
    setNodeError('')
    $fetch<{ nodes: RegisteredNode[] }>('/api/node-registry/nodes').then(result => {
      if (!cancelled) setNodes(result.nodes)
    }).catch(() => { if (!cancelled) setNodeError(t('nodes.logs.nodeLoadError')) })
      .finally(() => { if (!cancelled) setNodesLoaded(true) })
    return () => { cancelled = true }
  }, [allowed, t, nodeReload])
  return { nodes, nodesLoaded, setNodeReload, nodeError }
}

async function readEvents(node: string) {
  const result = await $fetch<{ node_uuid: string; events: NodeEvent[] }>(
    '/api/node-registry/nodes/' + encodeURIComponent(node) + '/events',
    { query: { limit: NODE_EVENT_LIMIT } },
  )
  if (result.node_uuid !== node || !Array.isArray(result.events)) throw new Error('Invalid event response')
  return result.events
}

interface SnapshotRequest {
  requestId: { current: number }
  setLoading: (loading: boolean) => void
  setEventError: (message: string) => void
  setSnapshot: (snapshot: { node: string; events: NodeEvent[] }) => void
}

function eventRefresh(allowed: boolean, node: string, t: TFunction, { requestId, setLoading, setEventError, setSnapshot }: SnapshotRequest) {
  return async () => {
    if (!allowed || !node) return
    const id = ++requestId.current
    const current = () => id === requestId.current
    setLoading(true)
    setEventError('')
    try {
      const events = await readEvents(node)
      if (current()) setSnapshot({ node, events })
    } catch {
      if (current()) setEventError(t('nodes.logs.loadError'))
    } finally {
      if (current()) setLoading(false)
    }
  }
}

function useEventSnapshot(allowed: boolean, node: string, t: TFunction) {
  const [snapshot, setSnapshot] = useState<{ node: string; events: NodeEvent[] } | null>(null)
  const [loading, setLoading] = useState(false)
  const [eventError, setEventError] = useState('')
  const requestId = useRef(0)
  const reset = () => { requestId.current++ }
  const refreshEvents = useMemo(() => eventRefresh(allowed, node, t, { requestId, setLoading, setEventError, setSnapshot }), [allowed, node, t])
  const events = snapshot?.node === node ? snapshot.events : []
  return { events, loading, eventError, refreshEvents, setEventError, reset }
}

function useEventFilterState() {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(25)
  return { search, setSearch, status, setStatus, page, setPage, size, setSize }
}

function useEventFeed(allowed: boolean, node: string, t: TFunction, filters: ReturnType<typeof useEventFilterState>) {
  const { refreshEvents, reset, setEventError, ...snapshot } = useEventSnapshot(allowed, node, t)
  const { setPage, setStatus } = filters
  useEffect(() => {
    setPage(0)
    setStatus('')
    setEventError('')
    void refreshEvents()
    return reset
  }, [refreshEvents])
  return { ...snapshot, refreshEvents }
}

function useFilteredEvents(events: NodeEvent[], category: ReturnType<typeof eventCategory>, filters: ReturnType<typeof useEventFilterState>) {
  const { t, i18n } = useTranslation()
  const { status, search, page, size } = filters
  const statusOptions = useMemo(() => Array.from(new Set(events.flatMap(event => event.status ? [event.status] : []))).sort(), [events])
  const visibleEvents = useMemo(() => events.filter(item => {
    const text = [
      t('nodes.eventTable.kind.' + item.kind, { defaultValue: item.kind }),
      item.kind, item.status && t('nodes.eventTable.status.' + item.status, { defaultValue: item.status }),
      item.status, eventCoreName(item.core_id), item.core_id, item.generation,
    ].join(' ').toLocaleLowerCase()
    return matchesEventCategory(item, category) && (!status || item.status === status) && text.includes(search.trim().toLocaleLowerCase())
  }), [events, category, status, search, i18n.language, t])
  const paged = nodeEventPage(visibleEvents, page, size)
  return { statusOptions, visibleEvents, paged }
}

function makeQueryUpdater(params: URLSearchParams, setParams: ReturnType<typeof useSearchParams>[1], setPage: (page: number) => void) {
  return (key: string, value: string) => {
    const next = new URLSearchParams(params)
    next.set(key, value)
    setPage(0)
    setParams(next, { replace: true })
  }
}

function downloadEvents(visibleEvents: NodeEvent[]) {
  const body = visibleEvents.map(item =>
    [item.timestamp, item.kind, item.core_id ?? '-', item.generation ?? '-', item.status ?? '-'].join(' | ')
  ).join('\n')
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'waylane-node-events-' + new Date().toISOString().slice(0, 10) + '.txt'
  anchor.click()
  URL.revokeObjectURL(url)
}

function useEventRoute(nodes: RegisteredNode[], canListNodes: boolean, setPage: (page: number) => void) {
  const [params, setParams] = useSearchParams()
  const requestedNode = params.get('node') ?? ''
  const nodeUUID = eventSourceNode(nodes, requestedNode, canListNodes)
  const category = eventCategory(params.get('category'))
  return { requestedNode, nodeUUID, category, updateQuery: makeQueryUpdater(params, setParams, setPage) }
}

export function useNodeLogs() {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.eventTable.' + key)
  const { admin } = useAdmin()
  const allowed = hasPermission(admin, 'nodes', 'logs')
  const canListNodes = hasPermission(admin, 'nodes', 'read')
  const directory = useNodesForEvents(allowed && canListNodes, t)
  const filters = useEventFilterState()
  const route = useEventRoute(directory.nodes, canListNodes, filters.setPage)
  const snapshot = useEventFeed(allowed, route.nodeUUID, t, filters)
  const visible = useFilteredEvents(snapshot.events, route.category, filters)
  return {
    t, tr, allowed, canListNodes, ...directory, nodesLoaded: !canListNodes || directory.nodesLoaded, ...route, ...filters, ...snapshot, ...visible,
    download: () => downloadEvents(visible.visibleEvents),
  }
}
