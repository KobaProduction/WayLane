import type { TFunction } from 'i18next'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { $fetch } from '@/shared/api/http'
import { useAdmin, hasPermission, canReadNodeConnections } from '@/entities/administrator'
import { useServerAssignments } from '@/entities/node'
import { coreLogSources, currentLogSource } from './core-log-source'
import { eventSourceNode } from './node-event-source'
import { eventPeriod, eventSnapshotRange, matchesEventPeriod } from './event-snapshot-window'
import { useNodeEventSnapshot, eventCategory, eventCoreName, matchesEventCategory, nodeEventPage, type NodeControlEvent } from '@/entities/node-event'

type RegisteredNode = { node_uuid: string; display_name: string; status: string }
type NodeDirectory = { phase: 'loading' | 'ready' | 'error'; nodes: RegisteredNode[] }
const emptyEvents: NodeControlEvent[] = []

function useNodesForEvents(allowed: boolean) {
  const [state, setState] = useState<NodeDirectory>({ phase: 'loading', nodes: [] })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    setState({ phase: 'loading', nodes: [] })
    $fetch<{ nodes: RegisteredNode[] }>('/api/node-registry/nodes').then(result => {
      if (!Array.isArray(result.nodes)) throw new Error('Invalid node directory')
      if (!cancelled) setState({ phase: 'ready', nodes: result.nodes })
    }).catch(() => { if (!cancelled) setState({ phase: 'error', nodes: [] }) })
    return () => { cancelled = true }
  }, [allowed, revision])
  return {
    ...state, nodes: allowed && state.phase === 'ready' ? state.nodes : [],
    reload: () => setRevision(value => value + 1),
  }
}

function useEventRoute(nodes: RegisteredNode[], canListNodes: boolean, setPage: (page: number) => void) {
  const [params, setParams] = useSearchParams()
  const requestedNode = params.get('node') ?? ''
  const nodeUUID = eventSourceNode(nodes, requestedNode, canListNodes)
  const category = eventCategory(params.get('category'))
  const period = eventPeriod(params.get('period'))
  const status = params.get('result') || ''
  const updateQuery = (key: 'node' | 'period' | 'category' | 'result', value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    if (key === 'node') { next.delete('result'); next.delete('engine') }
    setPage(0)
    setParams(next, { replace: true })
  }
  return { requestedNode, nodeUUID, category, period, status, updateQuery }
}

function useEventFilters() {
  const [search, setSearchText] = useState('')
  const [page, setPage] = useState(0)
  const [size, setPageSize] = useState(25)
  return {
    search, page, setPage, size,
    setSearch: (value: string) => { setSearchText(value); setPage(0) },
    setSize: (value: number) => { setPageSize(value); setPage(0) },
  }
}

function containsEventText(event: NodeControlEvent, term: string, t: TFunction, language: string) {
  const text = [
    t('nodes.eventTable.kind.' + event.kind, { defaultValue: event.kind }),
    event.operation && t('nodeEventDetails.operation.' + event.operation),
    event.error_code, event.error_code && t('nodeEventDetails.cause.' + event.error_code),
    event.kind, event.status && t('nodes.eventTable.status.' + event.status, { defaultValue: event.status }),
    event.status, eventCoreName(event.core_id), event.core_id, event.generation,
  ].join(' ').toLocaleLowerCase(language)
  return text.includes(term)
}

type EventRoute = ReturnType<typeof useEventRoute>

function useFilteredEvents(events: NodeControlEvent[], fetchedAt: number, route: EventRoute, search: string) {
  const { t, i18n } = useTranslation()
  const { category, period, status } = route
  const narrowed = useMemo(() => events.filter(event =>
    matchesEventCategory(event, category) && matchesEventPeriod(event, period, fetchedAt)),
  [events, category, period, fetchedAt])
  const statusOptions = useMemo(() => eventStatuses(narrowed, status), [narrowed, status])
  const language = i18n.resolvedLanguage ?? 'en'
  const term = search.trim().toLocaleLowerCase(language)
  const visibleEvents = useMemo(() => narrowed.filter(event =>
    (!status || event.status === status) && containsEventText(event, term, t, language)),
  [narrowed, status, term, t, language])
  return { statusOptions, visibleEvents }
}

function eventStatuses(events: NodeControlEvent[], retained: string) {
  const statuses = new Set(events.flatMap(event => event.status ? [event.status] : []))
  if (retained) statuses.add(retained)
  return [...statuses].sort()
}

function downloadEvents(visibleEvents: NodeControlEvent[]) {
  const body = visibleEvents.map(item =>
    [item.timestamp, item.kind, item.core_id ?? '-', item.generation ?? '-', item.status ?? '-', item.operation ?? '-', item.error_code ?? '-'].join(' | ')
  ).join('\n')
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'waylane-node-control-events-' + new Date().toISOString().slice(0, 10) + '.txt'
  anchor.click()
  URL.revokeObjectURL(url)
}

function useLogView(route: EventRoute, nodes: RegisteredNode[], canReadCore: boolean, connections: boolean) {
  const [params, setParams] = useSearchParams()
  const journal = !connections && (!canReadCore || params.get('view') === 'events' || params.has('category'))
  const query = useServerAssignments(!journal && canReadCore)
  const sources = coreLogSources(nodes, query.data)
  const nodeUUID = !journal && !route.requestedNode ? sources[0]?.row.node_uuid ?? route.nodeUUID : route.nodeUUID
  const source = currentLogSource(sources, nodeUUID, params.get('engine'))
  const selectCore = (key: string) => {
    const target = sources.find(item => item.key === key)
    if (target) setParams({ node: target.row.node_uuid, engine: target.row.engine }, { replace: true })
  }
  const showJournal = (events: boolean) => {
    const next = new URLSearchParams({ view: events ? 'events' : 'core' })
    if (nodeUUID) next.set('node', nodeUUID)
    if (source) next.set('engine', source.row.engine)
    setParams(next, { replace: true })
  }
  return { canReadCore, journal, showJournal, sources, source, selectCore, query, nodeUUID }
}

export function useNodeLogs(connections = false) {
  const { admin } = useAdmin()
  const allowed = connections ? canReadNodeConnections(admin) : hasPermission(admin, 'nodes', 'logs')
  const canListNodes = hasPermission(admin, 'nodes', 'read')
  const directory = useNodesForEvents(allowed && canListNodes)
  const filters = useEventFilters()
  const route = useEventRoute(directory.nodes, canListNodes, filters.setPage)
  const mode = useLogView(route, directory.nodes, allowed && canListNodes && hasPermission(admin, 'cores', 'read'), connections)
  const { snapshot, phase, refresh } = useNodeEventSnapshot(allowed && mode.journal, mode.nodeUUID)
  const events = snapshot?.events ?? emptyEvents
  const matching = useFilteredEvents(events, snapshot?.fetchedAt ?? 0, route, filters.search)
  const paged = nodeEventPage(matching.visibleEvents, filters.page, filters.size)
  const canDownload = phase === 'ready' && matching.visibleEvents.length > 0
  return {
    allowed, connections, canListNodes, directory, ...filters, ...route, ...mode, phase, refresh, ...matching, paged, canDownload,
    history: events, loaded: events.length, fetchedAt: snapshot?.fetchedAt ?? null, range: eventSnapshotRange(events),
    download: () => { if (canDownload) downloadEvents(matching.visibleEvents) },
  }
}
