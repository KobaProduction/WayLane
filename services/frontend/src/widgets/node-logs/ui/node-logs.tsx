import { CoreLogs } from '@/features/manage-server-runtime'
import { NODE_CORES } from '@/entities/node'
import { Link } from 'react-router'
import { Download, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Input } from '@/shared/ui/input'
import { CatalogReadFailure } from '@/shared/ui/catalog-read-failure'
import { EventCategorySelect, NodeEventTable } from '@/entities/node-event'
import { EVENT_PERIODS } from '../model/event-snapshot-window'
import { useNodeLogs } from '../model/use-node-logs'
import { Connections } from './connections'

type LogsView = ReturnType<typeof useNodeLogs>

function NodeLogSource({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { canListNodes, directory, requestedNode, nodeUUID, updateQuery } = view
  if (!canListNodes) return <NodeLogExactSource key={requestedNode} requestedNode={requestedNode} select={value => updateQuery('node', value)} />
  return <div className="grid min-w-0 flex-1 gap-1 sm:max-w-xs">
    <label htmlFor="log-node" className="text-sm font-medium">{t('nodes.controlJournal.node')}</label>
    <Select disabled={directory.phase !== 'ready' || !directory.nodes.length}
      value={nodeUUID} onValueChange={value => updateQuery('node', value)}>
      <SelectTrigger id="log-node" className="min-w-0 [&>span]:truncate [&>svg]:shrink-0">
        <SelectValue placeholder={t('nodes.controlJournal.selectNode')} />
      </SelectTrigger>
      <SelectContent>
        {directory.nodes.map(node => <SelectItem key={node.node_uuid} value={node.node_uuid}>{node.display_name}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>
}

function CoreSourcePicker({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { source, sources, selectCore, nodeUUID, query } = view
  return <div className="grid min-w-0 flex-1 gap-1 sm:max-w-xs">
    <label htmlFor="log-core" className="text-sm font-medium">{t('nodes.workspace.core')}</label>
    <Select value={source?.key ?? ''} disabled={!sources.length} onValueChange={selectCore}>
      <SelectTrigger id="log-core" className="min-w-0 [&>span]:truncate [&>svg]:shrink-0">
        <SelectValue placeholder={t(query.isPending ? 'nodes.workspace.loading' : 'serverInfo.notRunning')} />
      </SelectTrigger>
      <SelectContent>
        {sources.map(item => <SelectItem key={item.key} value={item.key}>
          {NODE_CORES.find(core => core.id === item.row.engine)?.name} {item.row.core_version}
          {item.row.node_uuid !== nodeUUID && ' · ' + item.node}
        </SelectItem>)}
      </SelectContent>
    </Select>
  </div>
}

function NodeLogExactSource({ requestedNode, select }: { requestedNode: string; select: (value: string) => void }) {
  const { t } = useTranslation()
  return <form className="flex items-center gap-2" onSubmit={event => {
    event.preventDefault()
    select(String(new FormData(event.currentTarget).get('node') ?? '').trim())
  }}>
    <Input name="node" aria-label={t('nodes.eventTable.nodeId')} placeholder={t('nodes.eventTable.nodeId')} defaultValue={requestedNode} required />
    <Button type="submit" variant="outline" size="sm">{t('nodes.controlJournal.selectNode')}</Button>
  </form>
}

function NodeLogActions({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { canListNodes, directory, phase, nodeUUID, refresh, canDownload, download, journal } = view
  return <div className="flex flex-wrap items-end gap-3">
    <div className="flex w-full min-w-0 flex-wrap items-end gap-3 sm:w-auto sm:flex-1 sm:basis-80">
      <NodeLogSource view={view} />
      {!journal && <CoreSourcePicker view={view} />}
    </div>
    {nodeUUID && canListNodes && <Button asChild size="sm" variant="link" className="px-0">
      <Link to={'/nodes/registry/' + encodeURIComponent(nodeUUID) + '?tab=overview'}>{t('nodes.controlJournal.backToNode')}</Link>
    </Button>}
    {!view.connections && view.canReadCore && <Button size="sm" variant="outline" className="ms-auto" onClick={() => view.showJournal(!journal)}>
      {t(journal ? 'nodes.logs.title' : 'runtime.history')}
    </Button>}
    {journal && <div className="flex flex-wrap items-center gap-2 sm:ms-auto">
      <Button size="sm" variant="outline" disabled={nodeUUID ? phase === 'loading' : !canListNodes || directory.phase !== 'ready'}
        onClick={() => nodeUUID ? void refresh() : directory.reload()}>
        <RefreshCw aria-hidden="true" className="me-1.5 size-4" />{t('nodes.controlJournal.refresh')}
      </Button>
      <Button size="sm" variant="outline" disabled={!canDownload} onClick={download}>
        <Download aria-hidden="true" className="me-1.5 size-4" />{t('nodes.controlJournal.export')}
      </Button>
    </div>}
  </div>
}

function NodeLogFilters({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { category, period, search, setSearch, status, statusOptions, updateQuery } = view
  return <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
    <Input aria-label={t('nodes.controlJournal.search')} placeholder={t('nodes.controlJournal.search')}
      value={search} onChange={event => setSearch(event.target.value)} className="h-9" />
    <EventCategorySelect value={category} onValueChange={value => updateQuery('category', value)} />
    <Select value={period} onValueChange={value => updateQuery('period', value)}>
      <SelectTrigger aria-label={t('nodes.controlJournal.periodLabel')}><SelectValue /></SelectTrigger>
      <SelectContent>
        {EVENT_PERIODS.map(value => <SelectItem key={value} value={value}>{t('nodes.controlJournal.period.' + value)}</SelectItem>)}
      </SelectContent>
    </Select>
    <Select value={status ? 'status:' + status : 'all'} onValueChange={value => updateQuery('result', value === 'all' ? '' : value.slice('status:'.length))}>
      <SelectTrigger aria-label={t('nodes.controlJournal.resultLabel')}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{t('nodes.controlJournal.allResults')}</SelectItem>
        {statusOptions.map(value => <SelectItem key={value} value={'status:' + value}>
          {t('nodes.eventTable.status.' + value, { defaultValue: value })}
        </SelectItem>)}
      </SelectContent>
    </Select>
  </div>
}

function NodeLogDirectoryStatus({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { canListNodes, directory, nodeUUID, requestedNode } = view
  if (!canListNodes && !nodeUUID) return <p role="status" className="text-sm text-muted-foreground">
    {t(requestedNode ? 'nodes.eventTable.nodeIdInvalid' : 'nodes.eventTable.nodeIdHint')}
  </p>
  if (!canListNodes) return null
  if (directory.phase === 'loading') return <p role="status" className="text-sm text-muted-foreground">{t('nodes.controlJournal.readingNodes')}</p>
  if (directory.phase === 'error') return <CatalogReadFailure retry={directory.reload} />
  if (!directory.nodes.length) return <p role="status" className="text-sm text-muted-foreground">{t('nodes.eventTable.noServers')}</p>
  if (!nodeUUID && requestedNode) return <p role="status" className="text-sm text-muted-foreground">{t('nodes.controlJournal.nodeUnavailable')}</p>
  return null
}

function NodeLogEventStatus({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { fetchedAt, loaded, phase, visibleEvents } = view
  if (phase === 'loading') return <p role="status" className="text-sm text-muted-foreground">{t('nodes.controlEvents.loading')}</p>
  if (phase === 'error') return <p role="alert" className="text-sm text-destructive">
    {t(fetchedAt === null ? 'nodes.controlJournal.readFailed' : 'nodes.controlJournal.staleSnapshot')}
  </p>
  if (visibleEvents.length) return null
  return <p role="status" className="py-3 text-sm text-muted-foreground">
    {t(loaded ? 'nodes.controlJournal.noMatches' : 'nodes.controlJournal.emptySnapshot')}
  </p>
}

function NodeLogPagination({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { paged, size, setPage, setSize } = view
  return <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
    <div className="flex items-center gap-2 text-muted-foreground">
      <label htmlFor="log-page-size">{t('nodes.eventTable.pageSize')}</label>
      <Select value={String(size)} onValueChange={value => setSize(Number(value))}>
        <SelectTrigger id="log-page-size" className="w-auto gap-2"><SelectValue /></SelectTrigger>
        <SelectContent>
          {[25, 50, 100].map(value => <SelectItem key={value} value={String(value)}>{value}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={paged.current === 0} onClick={() => setPage(paged.current - 1)}>{t('nodes.controlJournal.previous')}</Button>
      <span className="tabular-nums text-muted-foreground">{paged.current + 1}/{paged.pages}</span>
      <Button size="sm" variant="outline" disabled={paged.current + 1 >= paged.pages} onClick={() => setPage(paged.current + 1)}>{t('nodes.controlJournal.next')}</Button>
    </div>
  </div>
}

function SelectedCoreLogs({ view }: { view: LogsView }) {
  const { query, source } = view
  const { t } = useTranslation()
  if (query.isError) return <CatalogReadFailure retry={() => void query.refetch()} />
  if (query.isPending) return <p role="status">{t('nodes.workspace.loading')}</p>
  if (!source) return <p role="status" className="text-sm text-muted-foreground">{t('serverInfo.notRunning')}</p>
  if (view.connections) return <Connections key={source.key + '/' + source.row.generation} row={source.row} />
  return <CoreLogs row={source.row} compact />
}

export default function NodeLogs({ connections = false }: { connections?: boolean }) {
  const { t } = useTranslation()
  const view = useNodeLogs(connections)
  if (!view.allowed) return <p className="p-4 text-sm text-muted-foreground">{t('nodes.controlJournal.noAccess')}</p>
  return <section className="min-w-0 space-y-3 px-4 py-3" aria-label={t(connections ? 'connections.title' : 'nodes.logs.title')}>
    <NodeLogActions view={view} />
    <NodeLogDirectoryStatus view={view} />
    {!view.journal && view.nodeUUID && <SelectedCoreLogs view={view} />}
    {view.journal && view.nodeUUID && <>
      <NodeLogFilters view={view} />
      <NodeLogEventStatus view={view} />
      {view.paged.rows.length > 0 && <>
        <NodeEventTable key={view.nodeUUID} events={view.paged.rows} history={view.history} />
        <NodeLogPagination view={view} />
      </>}
    </>}
  </section>
}
