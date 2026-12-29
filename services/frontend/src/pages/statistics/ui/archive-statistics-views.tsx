import { useTranslation } from 'react-i18next'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { compactUuidLabel } from '@/shared/lib/compact-identifier'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card'
import { Table, TableBody, TableCell, TableRow } from '@/shared/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/shared/ui/toggle-group'
import type { DeviceStatisticsEntry } from '@/entities/usage-analytics'
import { formatBytes } from '@/shared/lib/formatByte'
import type { Direction } from '../model/analytics-view'
import type { useStatisticsModel } from '../model/use-statistics-model'
import type { ArchiveSection } from '../model/statistics-sections'
import { ArchiveNodeComparison } from './archive-node-comparison'
import { HistoryChart } from './history-chart'
import { StatisticsCheck, StatisticsInput, StatisticsSelect } from './statistics-fields'
import { useStatisticsStatusOptions } from './statistics-field-options'

type StatisticsModel = ReturnType<typeof useStatisticsModel>
const fmt = (n: number) => formatBytes(n, 2)
const filterGrid = 'grid min-w-0 items-end gap-3 sm:grid-cols-2 xl:grid-cols-4'

function ArchiveWindow({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  const { span, setSpan, from, setFrom, to, setTo, tab } = model
  const options = [
    { value: '1', label: t('statisticsSections.dayWindow') }, { value: '7', label: t('statisticsSections.weekWindow') },
    { value: '30', label: t('statisticsSections.monthWindow') }, { value: '90', label: t('statisticsSections.quarterWindow') },
    { value: 'custom', label: t('statisticsSections.customWindow') },
  ]
  if (tab === 'subscriptions') options.push({ value: 'all', label: t('statisticsSections.allTimeNoChart') })
  return <>
    <StatisticsSelect label={t('statisticsSections.period')} value={span} options={options} onChange={setSpan} />
    {span === 'custom' && <>
      <StatisticsInput label={t('statisticsSections.fromLocal')} type="date" value={from} onChange={e => setFrom(e.target.value)} />
      <StatisticsInput label={t('statisticsSections.toInclusiveLocal')} type="date" value={to} onChange={e => setTo(e.target.value)} />
    </>}
  </>
}

function ArchiveToolbar({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  const { span, tab, period, setPeriod, showExcluded, setShowExcluded, refresh, loading, validRange } = model
  return <Card>
    <CardHeader><CardTitle>{t('statisticsSections.archiveFilters')}</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <div className={filterGrid}>
        <ArchiveWindow model={model} />
        {span !== 'all' && tab !== 'devices' && <StatisticsSelect label={t('statisticsSections.grouping')} value={period}
          options={[{ value: 'hour', label: t('statisticsSections.hours') }, { value: 'day', label: t('statisticsSections.days') }]} onChange={setPeriod} />}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {tab !== 'devices' && <StatisticsCheck label={t('statisticsSections.includeExcluded')} checked={showExcluded} onChange={setShowExcluded} />}
        <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={loading || !validRange}>
          {loading ? t('loading') : t('statisticsSections.refresh')}
        </Button>
      </div>
    </CardContent>
  </Card>
}

const ARCHIVE_NODE_LIMIT = 20

function updateArchiveSelection(previous: number[] | null, id: number, checked: boolean) {
  const ids = previous ?? []
  if (!checked) return ids.filter(value => value !== id)
  return ids.length >= ARCHIVE_NODE_LIMIT ? ids : [...new Set([...ids, id])]
}

function ArchiveNodeChoiceList({ model, chosen }: { model: StatisticsModel; chosen: number[] }) {
  const { t } = useTranslation()
  const { catalog, setChosenNodes } = model
  return <>
    <p className="text-xs text-muted-foreground">{t('statisticsSections.selectionLimit', { selected: chosen.length, limit: ARCHIVE_NODE_LIMIT })}
      {catalog.catalog_truncated && <> · {t('statisticsSections.truncatedCatalog')}</>}
    </p>
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {catalog.nodes.map(node => <StatisticsCheck key={node.id} label={node.name} checked={chosen.includes(node.id)}
        disabled={chosen.length >= ARCHIVE_NODE_LIMIT && !chosen.includes(node.id)}
        onChange={checked => setChosenNodes(previous => updateArchiveSelection(previous, node.id, checked))} />)}
    </div>
  </>
}

function ArchiveNodeSelection({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  const { chosenNodes, setChosenNodes } = model
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup aria-label={t('statisticsSections.nodeScope')} type="single" variant="outline" size="sm"
        value={chosenNodes === null ? 'all' : 'selected'} onValueChange={mode => {
          if (mode === 'all') setChosenNodes(null)
          if (mode === 'selected') setChosenNodes(previous => previous ?? [])
        }}>
        <ToggleGroupItem value="all">{t('statisticsSections.allNodes')}</ToggleGroupItem>
        <ToggleGroupItem value="selected">{t('statisticsSections.chooseNodes')}</ToggleGroupItem>
      </ToggleGroup>
      {chosenNodes !== null && <Button variant="ghost" size="sm" disabled={!chosenNodes.length} onClick={() => setChosenNodes([])}>
        {t('statisticsSections.clearNodes')}
      </Button>}
    </div>
    {chosenNodes !== null && <ArchiveNodeChoiceList model={model} chosen={chosenNodes} />}
  </div>
}

function NodeArchive({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  const { history, catalog, colorOf, metric, setMetric, chosenNodes } = model
  const selectedNodes = chosenNodes?.map(id => ({ id, name: catalog.nodes.find(node => node.id === id)?.name ?? '' })) ?? []
  const direction: Direction = history.direction_available ? metric : 'total'
  return <Card>
    <CardHeader><CardTitle>{t('statisticsSections.archivedNodesData')}</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <div className="max-w-xs"><StatisticsSelect label={t('statisticsSections.metric')} value={direction} onChange={setMetric}
        options={[{ value: 'total', label: t('statisticsSections.total') },
          { value: 'upload', label: t('statisticsSections.upload'), disabled: !history.direction_available },
          { value: 'download', label: t('statisticsSections.download'), disabled: !history.direction_available }]} /></div>
      <ArchiveNodeSelection model={model} />
      {chosenNodes?.length === 0 ? <p role="status" className="text-sm text-muted-foreground">{t('statisticsSections.chooseNodesForComparison')}</p> :
        <><HistoryChart rows={history.rows} nodes={catalog.nodes} direction={direction} colorOf={colorOf} />
          <ArchiveNodeComparison history={history} selectedNodes={selectedNodes} /></>}
      {!history.direction_available && <p className="text-sm text-muted-foreground">{t('statisticsSections.archiveDirectionsLimited')}</p>}
    </CardContent>
  </Card>
}

function SubscriptionArchiveFilters({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  const states = useStatisticsStatusOptions()
  const { orientation, setOrientation, nodeId, setNodeId, subscriptionUuid, setSubscriptionUuid, status, setStatus, catalog } = model
  return <div className={filterGrid}>
    <StatisticsSelect label={t('statisticsSections.orientation')} value={orientation} onChange={setOrientation}
      options={[{ value: 'node', label: t('statisticsSections.nodesToSubscriptions') }, { value: 'subscription', label: t('statisticsSections.subscriptionsToNodes') }]} />
    <StatisticsSelect label={t('statisticsSections.node')} value={nodeId} onChange={setNodeId}
      options={[{ value: '', label: t('statisticsSections.allNodes') }, ...catalog.nodes.map(node => ({ value: String(node.id), label: node.name }))]} />
    <StatisticsSelect label={t('statisticsSections.subscription')} value={subscriptionUuid} onChange={setSubscriptionUuid}
      options={[{ value: '', label: t('statisticsSections.all') }, ...catalog.subscriptions.map(item => ({ value: item.uuid, label: item.uuid }))]} />
    <StatisticsSelect label={t('statisticsSections.subscriptionStatus')} value={status} onChange={setStatus} options={states} />
  </div>
}

function SubscriptionArchiveHistory({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  const { span, nodeId, subscriptionUuid, trafficSeries, colorOf } = model
  if (span === 'all') return <p className="text-xs text-muted-foreground">{t('statisticsSections.chartNeedsWindow')}</p>
  if (nodeId && subscriptionUuid) return <p className="text-xs text-muted-foreground">{t('statisticsSections.chartNeedsOneFocus')}</p>
  if (!nodeId && !subscriptionUuid) return null
  const history = trafficSeries.rows.map(row => ({
    period_start: row.period_start, node_id: row.series_id,
    node_name: trafficSeries.series.find(candidate => candidate.id === row.series_id)?.name || String(row.series_id),
    total_bytes: row.total_bytes, upload: null, download: null,
  }))
  return <section className="space-y-2 border-t pt-3">
    <h3 className="text-sm font-medium">{t(subscriptionUuid ? 'statisticsSections.subscriptionByNode' : 'statisticsSections.nodeBySubscription')}</h3>
    {trafficSeries.truncated && <p className="text-xs text-amber-600">{t('statisticsSections.seriesTruncated')}</p>}
    <HistoryChart direction="total" colorOf={colorOf} nodes={trafficSeries.series} rows={history} />
    <p className="text-xs text-muted-foreground">{t('statisticsSections.seriesLimit')}</p>
  </section>
}

function SubscriptionArchiveGroups({ groups }: Pick<StatisticsModel, 'groups'>) {
  const { t } = useTranslation()
  if (!groups.length) return <p className="text-sm text-muted-foreground">{t('statisticsSections.noFilterData')}</p>
  return <Accordion type="multiple" className="max-h-[34rem] overflow-auto">
    {groups.map(group => <AccordionItem key={group.id} value={group.id}>
      <AccordionTrigger className="gap-2">
        <span className="flex min-w-0 flex-1 justify-between gap-3"><bdi className="break-all" title={group.name}>{compactUuidLabel(group.name)}</bdi><span>{fmt(group.total)}</span></span>
      </AccordionTrigger>
      <AccordionContent><Table><TableBody>
        {[...group.details].sort((a, b) => b.total - a.total).map(item => <TableRow key={item.id}>
          <th scope="row" className="break-all px-2 py-1.5 text-start font-normal"><bdi title={item.name}>{compactUuidLabel(item.name)}</bdi></th>
          <TableCell className="text-end tabular-nums">{fmt(item.total)}</TableCell>
        </TableRow>)}
      </TableBody></Table></AccordionContent>
    </AccordionItem>)}
  </Accordion>
}

function SubscriptionArchive({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  const total = model.matrix.rows.reduce((sum, row) => sum + row.total_bytes, 0)
  return <Card>
    <CardHeader><CardTitle>{t('statisticsSections.archivedSubscriptionsData')}</CardTitle>
      <CardDescription>{t('statisticsSections.subscriptionArchiveScope')}</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      <SubscriptionArchiveFilters model={model} />
      <p className="text-sm">{t('statisticsSections.shownTraffic')}: <strong>{fmt(total)}</strong></p>
      <SubscriptionArchiveHistory model={model} />
      <SubscriptionArchiveGroups groups={model.groups} />
    </CardContent>
  </Card>
}

function DeviceDistribution({ title, rows }: { title: string; rows: DeviceStatisticsEntry[] }) {
  const { t } = useTranslation()
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent>
    {rows.length ? <Table aria-label={title}><TableBody>{rows.map(row => <TableRow key={row.name}>
      <th scope="row" className="break-words px-2 py-1.5 text-start font-normal">{row.name}</th>
      <TableCell className="text-end tabular-nums">{row.count}</TableCell>
    </TableRow>)}</TableBody></Table> : <p className="text-sm text-muted-foreground">{t('statisticsSections.noFilterData')}</p>}
  </CardContent></Card>
}

function DevicesReport({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  const { devices } = model
  return <div className="space-y-3">
    <div className="grid gap-3 md:grid-cols-2">
      <DeviceDistribution title={t('statisticsSections.deviceSystems')} rows={devices?.systems ?? []} />
      <DeviceDistribution title={t('statisticsSections.deviceVersions')} rows={devices?.versions ?? []} />
      <DeviceDistribution title={t('statisticsSections.deviceModels')} rows={devices?.models ?? []} />
      <DeviceDistribution title={t('statisticsSections.deviceClients')} rows={devices?.user_agents ?? []} />
    </div>
    <Card><CardHeader><CardTitle>{t('statisticsSections.deviceRecent')}</CardTitle>
      <CardDescription>{t('statisticsSections.deviceObservationScope')}</CardDescription></CardHeader>
      <CardContent><Table containerClassName="max-h-80"><TableBody>
        {devices?.recent.map((row, index) => <TableRow key={row.subscription_uuid + ':' + index}>
          <th scope="row" className="break-all px-2 py-1.5 text-start font-normal"><CompactIdentifier value={row.subscription_uuid} />
            <p className="text-xs text-muted-foreground">{[row.system, row.version, row.model].filter(Boolean).join(' / ')}</p></th>
          <TableCell className="text-end">{row.last_used_at ? new Date(row.last_used_at).toLocaleString() : t('nodes.workspace.unavailable')}</TableCell>
        </TableRow>)}
      </TableBody></Table></CardContent></Card>
  </div>
}

function ReportFeedback({ model }: { model: StatisticsModel }) {
  const { t } = useTranslation()
  if (!model.validRange && model.tab !== 'filters') return <Alert variant="destructive"><AlertDescription>{t('statisticsSections.invalidArchiveDates')}</AlertDescription></Alert>
  if (model.error) return <Alert variant="destructive"><AlertDescription>{model.error}</AlertDescription></Alert>
  if (model.loading && !model.ready) return <p role="status">{t('loading')}</p>
  return null
}

const archiveViews = { subscriptions: SubscriptionArchive, nodes: NodeArchive, devices: DevicesReport } as const

export function ArchiveReport({ model, section }: { model: StatisticsModel; section: ArchiveSection }) {
  const { t } = useTranslation()
  const View = archiveViews[section]
  const showData = model.ready || (section === 'nodes' && model.chosenNodes?.length === 0)
  return <>
    <ArchiveToolbar model={model} />
    <ReportFeedback model={model} />
    {model.catalogError && <Alert variant="destructive"><AlertDescription>{model.catalogError}</AlertDescription></Alert>}
    {showData && !model.error && model.validRange && <>
      {(model.history.truncated || model.matrix.truncated) && <p className="text-xs text-muted-foreground">{t('statisticsSections.aggregatesTruncated')}</p>}
      <View model={model} />
    </>}
  </>
}
