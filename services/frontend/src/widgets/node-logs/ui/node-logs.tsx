import { Link } from 'react-router'
import { Download, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CatalogReadFailure } from '@/shared/ui/catalog-read-failure'
import { EVENT_CATEGORIES, NODE_EVENT_LIMIT, NodeEventTable } from '@/entities/node-event'
import { EVENT_PERIODS } from '../model/event-snapshot-window'
import { useNodeLogs } from '../model/use-node-logs'

const selectClass = 'border-input bg-background h-9 min-w-0 rounded-md border px-2 text-sm'
type LogsView = ReturnType<typeof useNodeLogs>

function NodeLogSource({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { canListNodes, directory, requestedNode, nodeUUID, updateQuery } = view
  if (!canListNodes) return <NodeLogExactSource key={requestedNode} requestedNode={requestedNode} select={value => updateQuery('node', value)} />
  return <select aria-label={t('nodes.controlJournal.node')} className={selectClass + ' max-w-full sm:max-w-64'}
    disabled={directory.phase !== 'ready' || !directory.nodes.length}
    value={nodeUUID} onChange={event => updateQuery('node', event.target.value)}>
    {!nodeUUID && <option value="">{t('nodes.controlJournal.selectNode')}</option>}
    {directory.nodes.map(node => <option key={node.node_uuid} value={node.node_uuid}>{node.display_name}</option>)}
  </select>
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
  const { canListNodes, directory, phase, nodeUUID, refresh, canDownload, download } = view
  return <div className="flex flex-wrap items-center gap-2">
    <NodeLogSource view={view} />
    {nodeUUID && canListNodes && <Link className="text-sm text-primary hover:underline" to={'/nodes/registry/' + encodeURIComponent(nodeUUID) + '?tab=diagnostics'}>{t('nodes.controlJournal.backToNode')}</Link>}
    <div className="flex flex-wrap items-center gap-2 sm:ms-auto">
      <Button size="sm" variant="outline" disabled={nodeUUID ? phase === 'loading' : !canListNodes || directory.phase !== 'ready'}
        onClick={() => nodeUUID ? void refresh() : directory.reload()}>
        <RefreshCw aria-hidden="true" className="me-1.5 size-4" />{t('nodes.controlJournal.refresh')}
      </Button>
      <Button size="sm" variant="outline" disabled={!canDownload} onClick={download}>
        <Download aria-hidden="true" className="me-1.5 size-4" />{t('nodes.controlJournal.export')}
      </Button>
    </div>
  </div>
}

function NodeLogFilters({ view }: { view: LogsView }) {
  const { t } = useTranslation()
  const { category, period, search, setSearch, status, statusOptions, updateQuery } = view
  return <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
    <Input aria-label={t('nodes.controlJournal.search')} placeholder={t('nodes.controlJournal.search')}
      value={search} onChange={event => setSearch(event.target.value)} className="h-9" />
    <select aria-label={t('nodes.eventTable.categoryLabel')} value={category} className={selectClass}
      onChange={event => updateQuery('category', event.target.value)}>
      {EVENT_CATEGORIES.map(value => <option key={value} value={value}>{t('nodes.eventTable.category.' + value)}</option>)}
    </select>
    <select aria-label={t('nodes.controlJournal.periodLabel')} value={period} className={selectClass}
      onChange={event => updateQuery('period', event.target.value)}>
      {EVENT_PERIODS.map(value => <option key={value} value={value}>{t('nodes.controlJournal.period.' + value)}</option>)}
    </select>
    <select aria-label={t('nodes.controlJournal.resultLabel')} value={status} className={selectClass}
      onChange={event => updateQuery('result', event.target.value)}>
      <option value="">{t('nodes.controlJournal.allResults')}</option>
      {statusOptions.map(value => <option key={value} value={value}>{t('nodes.eventTable.status.' + value, { defaultValue: value })}</option>)}
    </select>
  </div>
}

function NodeLogSnapshot({ view }: { view: LogsView }) {
  const { t, i18n } = useTranslation()
  const { fetchedAt, loaded, range, visibleEvents } = view
  const fmt = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' })
  return <div className="space-y-1 text-xs text-muted-foreground" role="note" aria-label={t('nodes.controlJournal.scopeLabel')}>
    <p>{t('nodes.controlJournal.scope', { limit: NODE_EVENT_LIMIT })}</p>
    {fetchedAt !== null && <p>{t('nodes.controlJournal.snapshot', { time: fmt.format(fetchedAt), matched: visibleEvents.length, loaded })}</p>}
    {range && <p>{t('nodes.controlJournal.loadedRange', { oldest: fmt.format(range.oldest), newest: fmt.format(range.newest) })}</p>}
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
    <label className="flex items-center gap-2 text-muted-foreground">{t('nodes.eventTable.pageSize')}
      <select className={selectClass} value={size} onChange={event => setSize(Number(event.target.value))}>
        {[25, 50, 100].map(value => <option key={value} value={value}>{value}</option>)}
      </select>
    </label>
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={paged.current === 0} onClick={() => setPage(paged.current - 1)}>{t('nodes.controlJournal.previous')}</Button>
      <span className="tabular-nums text-muted-foreground">{paged.current + 1}/{paged.pages}</span>
      <Button size="sm" variant="outline" disabled={paged.current + 1 >= paged.pages} onClick={() => setPage(paged.current + 1)}>{t('nodes.controlJournal.next')}</Button>
    </div>
  </div>
}

export default function NodeLogs() {
  const { t } = useTranslation()
  const view = useNodeLogs()
  if (!view.allowed) return <p className="p-4 text-sm text-muted-foreground">{t('nodes.controlJournal.noAccess')}</p>
  return <section className="min-w-0 space-y-3 px-4 py-3" aria-label={t('nodes.logs.title')}>
    <NodeLogActions view={view} />
    <NodeLogDirectoryStatus view={view} />
    <NodeLogSnapshot view={view} />
    {view.nodeUUID && <>
      <NodeLogFilters view={view} />
      <NodeLogEventStatus view={view} />
      {view.paged.rows.length > 0 && <>
        <NodeEventTable key={view.nodeUUID} events={view.paged.rows} details />
        <NodeLogPagination view={view} />
      </>}
    </>}
  </section>
}
