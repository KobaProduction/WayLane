import { Link } from 'react-router'
import { Download, RefreshCw } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { EVENT_CATEGORIES, NodeEventTable } from '@/entities/node-event'
import { useNodeLogs } from '../model/use-node-logs'

const selectClass = 'border-input bg-background h-9 min-w-0 rounded-md border px-2 text-sm'
type LogsView = ReturnType<typeof useNodeLogs>

function NodeLogActions({ view }: { view: LogsView }) {
  const {
    t, tr, canListNodes, nodes, nodesLoaded, requestedNode, nodeUUID, updateQuery,
    loading, visibleEvents, nodeError, eventError, refreshEvents, setNodeReload, download,
  } = view
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canListNodes ? <select aria-label={t('nodes.logs.nodeSelect')} className={selectClass + ' max-w-full sm:max-w-64'}
        value={nodeUUID} onChange={event => updateQuery('node', event.target.value)}>
        {!nodeUUID && <option value="">{tr('selectServer')}</option>}
        {nodes.map(node => <option key={node.node_uuid} value={node.node_uuid}>{node.display_name}</option>)}
      </select> : <form key={requestedNode} className="flex items-center gap-2" onSubmit={event => {
        event.preventDefault()
        updateQuery('node', String(new FormData(event.currentTarget).get('node') ?? '').trim())
      }}>
        <Input name="node" aria-label={tr('nodeId')} placeholder={tr('nodeId')} defaultValue={requestedNode} required />
        <Button type="submit" variant="outline" size="sm">{tr('selectServer')}</Button>
      </form>}
      {nodeUUID && canListNodes && <Link className="text-sm text-primary hover:underline" to={'/nodes/registry/' + encodeURIComponent(nodeUUID) + '?tab=diagnostics'}>{tr('server')}</Link>}
      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        <Button size="sm" variant="outline" disabled={loading || !nodesLoaded || (!canListNodes && !nodeUUID)} onClick={() => nodeUUID ? void refreshEvents() : setNodeReload(value => value + 1)}>
          <RefreshCw className="mr-1.5 size-4" />{t('nodes.workspace.refresh')}
        </Button>
        <Button size="sm" variant="outline" disabled={loading || Boolean(nodeError || eventError) || !visibleEvents.length} onClick={download}><Download className="mr-1.5 size-4" />{t('nodes.logs.export')}</Button>
      </div>
    </div>
  )
}

export default function NodeLogs() {
  const view = useNodeLogs()
  const {
    t, tr, allowed, canListNodes, nodes, nodesLoaded, requestedNode, nodeUUID, category, events, search,
    setSearch, status, setStatus, setPage, size, setSize, loading,
    nodeError, eventError, statusOptions, visibleEvents, paged, updateQuery,
  } = view
  if (!allowed) return <p className="p-4 text-sm text-muted-foreground">{t('nodes.logs.noAccess')}</p>
  return <section className="min-w-0 space-y-3 px-4 py-3">
    <NodeLogActions view={view} />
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
    {nodesLoaded && requestedNode && !nodeUUID && !nodeError && <p role="status" className="text-sm text-muted-foreground">{tr(canListNodes ? 'serverUnavailable' : 'nodeIdInvalid')}</p>}
    {nodesLoaded && !nodes.length && !requestedNode && !nodeError && <p role="status" className="text-sm text-muted-foreground">
      {tr(canListNodes ? 'noServers' : 'nodeIdHint')}
    </p>}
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
