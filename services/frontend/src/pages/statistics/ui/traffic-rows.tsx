import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, ChevronRight, EyeOff, Eye, Filter, ChartNoAxesCombined } from 'lucide-react'
import { oppositeTrafficGroup, RANKING_MAX_EXCLUDED, type RankingFilters, type TrafficGroupBy, type TrafficRanking, type TrafficRankingRow } from '@/entities/usage-analytics'
import { formatBytes } from '@/shared/lib/formatByte'
import { compactUuidLabel } from '@/shared/lib/compact-identifier'
import { Button } from '@/shared/ui/button'
import { sharePercent } from '../model/traffic-ranking'
import { useTrafficRanking, type TrafficScope } from '../model/use-traffic-ranking'
import type { ServerObservation } from '../model/use-node-traffic'
import { Pages, TunnelDetails } from './node-traffic'
import { useStatisticsStatusOptions } from './statistics-field-options'

type Selection = { id: string; label: string }
export type RowActions = {
  node?: ServerObservation
  focus: (group: TrafficGroupBy, row: TrafficRankingRow) => void
  toggle: (group: TrafficGroupBy, id: string) => void
  compare: (item: Selection) => void
  selected: Selection[]
}
type Props = RowActions & {
  scope: TrafficScope
  data: TrafficRanking
  parent?: string
  focusPeer: (filter: Partial<RankingFilters>) => void
}

function Breakdown({ parent, ...props }: Props & { parent: string }) {
  const { t } = useTranslation()
  const [offset, move] = useState(0)
  const { data, isError } = useTrafficRanking(props.scope, offset, parent)
  if (isError) return <p role="alert">{t('serverStats.error')}</p>
  if (!data) return <p role="status">{t('trafficView.loading')}</p>
  return <div className="rounded-lg bg-muted/40 px-2">
    <TrafficRows {...props} parent={parent} data={data} />
    <Pages more={data.has_more} offset={offset} move={move} />
  </div>
}

function Details({ row, ...props }: Props & { row: TrafficRankingRow }) {
  const { t } = useTranslation()
  const { data, scope, parent } = props
  const byNode = data.group_by === 'node'
  const nodeId = byNode ? row.id : parent || scope.filters.nodeId
  const subscriptionId = byNode ? parent || scope.filters.subscriptionId : row.id
  if (!nodeId || !subscriptionId) return <Breakdown {...props} parent={row.id} />
  const pair = { nodeId, subscriptionId, start: data.start, end: data.end, revision: scope.revision }
  return <div className="space-y-2 ps-2 text-sm sm:ps-4">
    {props.node && <Link to={'/statistics/subscription-traffic?subscription_uuid=' + subscriptionId} className="text-primary hover:underline">
      {t('serverStats.allServers')}
    </Link>}
    {row.has_peers && <TunnelDetails key={JSON.stringify([nodeId, subscriptionId, data.start, data.end])} scope={pair} focus={props.focusPeer} />}
  </div>
}

function Actions({ row, group, scope, selected, compare, parent, toggle, focus }: Props & { row: TrafficRankingRow; group: TrafficGroupBy }) {
  const { t } = useTranslation()
  const hidden = scope.hidden[group].includes(row.id)
  const checked = selected.some(s => s.id === row.id)
  const label = row.name || row.id
  const Hide = hidden ? Eye : EyeOff
  return <div className="flex items-center justify-end text-muted-foreground">
    {!parent && <Button variant="ghost" size="icon" className="size-8 aria-pressed:bg-primary/10 aria-pressed:text-primary"
      title={t('trafficView.compare')} aria-label={t('trafficView.compare') + ' ' + label} aria-pressed={checked}
      disabled={!checked && selected.length >= 4} onClick={() => compare({ id: row.id, label })}><ChartNoAxesCombined /></Button>}
    <Button variant="ghost" size="icon" className="size-8" title={t('trafficView.focus')}
      aria-label={t('trafficView.focus') + ' ' + label} onClick={() => focus(group, row)}><Filter /></Button>
    <Button variant="ghost" size="icon" className="size-8" disabled={!hidden && scope.hidden[group].length >= RANKING_MAX_EXCLUDED}
      title={t(hidden ? 'trafficView.show' : 'trafficView.hide')} aria-label={t(hidden ? 'trafficView.show' : 'trafficView.hide') + ' ' + label}
      onClick={() => toggle(group, row.id)}><Hide /></Button>
  </div>
}

function UsageRow({ row, ...props }: Props & { row: TrafficRankingRow }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const { data, scope, parent } = props
  const { metric, group } = scope.filters
  const kind = parent ? oppositeTrafficGroup(group) : group
  const paired = parent || (kind === 'node' ? scope.filters.subscriptionId : scope.filters.nodeId)
  const expandable = !paired || row.has_peers || !!props.node
  const total = { upload: data.total_upload, download: data.total_download, total_bytes: data.total_bytes }[metric]
  const percent = sharePercent(row[metric], total)
  const status = useStatisticsStatusOptions().find(s => s.value === row.status)
  const name = row.name || row.id
  return <li className="space-y-2 py-2">
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
      <button type="button" className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-start text-sm tabular-nums enabled:hover:text-primary sm:grid-cols-[minmax(0,1fr)_8rem_8rem_7rem]"
        disabled={!expandable} aria-expanded={expandable ? open : undefined} onClick={() => setOpen(!open)}>
        <span className="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1">
          {expandable && <ChevronRight className={'size-4 shrink-0 ' + (open ? 'rotate-90' : '')} />}
          <span className="truncate font-medium" title={row.id}>{compactUuidLabel(name)}</span>
          {row.has_peers && <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary" title="WireGuard / AmneziaWG">WG</span>}
          {status && <span className="hidden text-xs text-muted-foreground md:block">{status.label}</span>}
        </span>
        <span className={metric === 'upload' ? 'hidden items-center justify-end gap-1 sm:flex' : 'flex items-center gap-1 sm:justify-end'}><ArrowDown className="size-3 text-blue-500" aria-label={t('serverStats.download')} />{formatBytes(Number(row.download))}</span>
        <span className={metric === 'download' ? 'hidden items-center justify-end gap-1 sm:flex' : 'flex items-center gap-1 sm:justify-end'}><ArrowUp className="size-3 text-teal-500" aria-label={t('serverStats.upload')} />{formatBytes(Number(row.upload))}</span>
        <span className={metric === 'total_bytes' ? 'col-span-2 text-end font-semibold sm:col-span-1' : 'text-end font-semibold'}>{formatBytes(Number(row.total_bytes))}</span>
        <span className="col-span-full flex items-center gap-2 text-xs text-muted-foreground sm:ps-6">
          <span className="h-1 flex-1 rounded-full bg-muted"><span className="block h-full rounded-full bg-primary/75" style={{ width: percent + '%' }} /></span>
          {percent}%
        </span>
      </button>
      <Actions {...props} row={row} group={kind} />
    </div>
    {expandable && open && <Details {...props} row={row} />}
  </li>
}

export function TrafficRows(props: Props) {
  return <ol className="min-w-0 divide-y">{props.data.rows.map(row => <UsageRow key={row.id} row={row} {...props} />)}</ol>
}
