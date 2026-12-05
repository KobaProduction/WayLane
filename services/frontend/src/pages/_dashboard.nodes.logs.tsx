import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { Download, RefreshCw } from 'lucide-react'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { EVENT_CATEGORIES, NODE_EVENT_LIMIT, NodeEventTable, eventCategory, eventCoreName, matchesEventCategory, nodeEventPage, type NodeControlEvent } from '@/features/nodes/components/node-event-table'

export type RegisteredNode = {
  node_uuid: string
  display_name: string
  status: string
  last_seen_at?: string | null
}
export type NodeEvent = NodeControlEvent

export default function NodeLogs() {
  const { t, i18n } = useTranslation()
  const tr = (key: string) => t('nodes.eventTable.' + key)
  const { admin } = useAdmin()
  const allowed = hasPermission(admin, 'nodes', 'logs')
  const [params, setParams] = useSearchParams()
  const [nodes, setNodes] = useState<RegisteredNode[]>([])
  const [nodesLoaded, setNodesLoaded] = useState(false)
  const [nodeReload, setNodeReload] = useState(0)
  const requestedNode = params.get('node') ?? ''
  const nodeUUID = requestedNode ? (nodes.some(item => item.node_uuid === requestedNode) ? requestedNode : '') : nodes[0]?.node_uuid ?? ''
  const category = eventCategory(params.get('category'))
  const [snapshot, setSnapshot] = useState<{ node: string; events: NodeEvent[] } | null>(null)
  const events = snapshot?.node === nodeUUID ? snapshot.events : []
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(25)
  const [loading, setLoading] = useState(false)
  const [nodeError, setNodeError] = useState('')
  const [eventError, setEventError] = useState('')
  const requestId = useRef(0)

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

  const refreshEvents = useCallback(async () => {
    if (!allowed || !nodeUUID) return
    const id = ++requestId.current
    setLoading(true)
    setEventError('')
    try {
      const result = await $fetch<{ node_uuid: string; events: NodeEvent[] }>(
        '/api/node-registry/nodes/' + encodeURIComponent(nodeUUID) + '/events',
        { query: { limit: NODE_EVENT_LIMIT } },
      )
      if (id !== requestId.current) return
      if (result.node_uuid !== nodeUUID || !Array.isArray(result.events)) throw new Error('Invalid event response')
      setSnapshot({ node: nodeUUID, events: result.events })
    } catch {
      if (id === requestId.current) setEventError(t('nodes.logs.loadError'))
    } finally { if (id === requestId.current) setLoading(false) }
  }, [allowed, nodeUUID, t])

  useEffect(() => {
    setPage(0)
    setStatus('')
    setEventError('')
    void refreshEvents()
    return () => { requestId.current++ }
  }, [refreshEvents])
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
  const updateQuery = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    next.set(key, value)
    setPage(0)
    setParams(next, { replace: true })
  }
  const download = () => {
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

  if (!allowed) return <p className="p-4 text-sm text-muted-foreground">{t('nodes.logs.noAccess')}</p>
  const selectClass = 'border-input bg-background h-9 min-w-0 rounded-md border px-2 text-sm'
  return <section className="min-w-0 space-y-3 px-4 py-3">
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label={t('nodes.logs.nodeSelect')} className={selectClass + ' max-w-full sm:max-w-64'}
        value={nodeUUID} onChange={event => updateQuery('node', event.target.value)}>
        {!nodeUUID && <option value="">{tr('selectServer')}</option>}
        {nodes.map(node => <option key={node.node_uuid} value={node.node_uuid}>{node.display_name}</option>)}
      </select>
      {nodeUUID && hasPermission(admin, 'nodes', 'read') && <Link className="text-sm text-primary hover:underline" to={'/nodes/registry/' + encodeURIComponent(nodeUUID) + '?tab=diagnostics'}>{tr('server')}</Link>}
      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        <Button size="sm" variant="outline" disabled={loading || !nodesLoaded} onClick={() => nodeUUID ? void refreshEvents() : setNodeReload(value => value + 1)}>
          <RefreshCw className="mr-1.5 size-4" />{t('nodes.workspace.refresh')}
        </Button>
        <Button size="sm" variant="outline" disabled={!visibleEvents.length} onClick={download}><Download className="mr-1.5 size-4" />{t('nodes.logs.export')}</Button>
      </div>
    </div>
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <Input aria-label={t('nodes.logs.searchPlaceholder')} placeholder={t('nodes.logs.searchPlaceholder')}
        value={search} onChange={event => { setSearch(event.target.value); setPage(0) }} className="h-9" />
      <select aria-label={tr('categoryLabel')} value={category} className={selectClass}
        onChange={event => updateQuery('category', event.target.value)}>
        {EVENT_CATEGORIES.map(value => <option key={value} value={value}>{tr('category.' + value)}</option>)}
      </select>
      <select aria-label={t('nodes.logs.allStatuses')} value={status} className={selectClass}
        onChange={event => { setStatus(event.target.value); setPage(0) }}>
        <option value="">{t('nodes.logs.allStatuses')}</option>
        {statusOptions.map(value => <option key={value} value={value}>{t('nodes.eventTable.status.' + value, { defaultValue: value })}</option>)}
      </select>
    </div>
    <p className="text-xs text-muted-foreground">{tr('window')} · {visibleEvents.length}/{events.length}</p>
    {(nodeError || eventError) && <p role="alert" className="text-sm text-destructive">{nodeError || eventError}</p>}
    {nodesLoaded && requestedNode && !nodeUUID && !nodeError && <p role="status" className="text-sm text-muted-foreground">{tr('serverUnavailable')}</p>}
    {(!nodesLoaded || loading) && <p role="status" className="text-sm text-muted-foreground">{t('nodes.controlEvents.loading')}</p>}
    {paged.rows.length > 0 ? <NodeEventTable key={nodeUUID} events={paged.rows} details /> :
      !loading && nodesLoaded && !!nodeUUID && !nodeError && !eventError && <p className="py-3 text-sm text-muted-foreground">{events.length ? t('nodes.logs.empty') : t('nodes.logs.none')}</p>}
    {events.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <label className="flex items-center gap-2 text-muted-foreground">{tr('pageSize')}
        <select className={selectClass} value={size} onChange={event => { setSize(Number(event.target.value)); setPage(0) }}>
          {[25, 50, 100].map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={paged.current === 0} onClick={() => setPage(paged.current - 1)}>{t('nodes.blazecore.previous')}</Button>
        <span className="tabular-nums text-muted-foreground">{paged.current + 1}/{paged.pages}</span>
        <Button size="sm" variant="outline" disabled={paged.current + 1 >= paged.pages} onClick={() => setPage(paged.current + 1)}>{t('nodes.blazecore.next')}</Button>
      </div>
    </div>}
  </section>
}
