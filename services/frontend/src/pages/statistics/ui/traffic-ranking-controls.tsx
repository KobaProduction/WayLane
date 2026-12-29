import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Filter, RefreshCw, X } from 'lucide-react'
import type { RankingFilters } from '@/entities/usage-analytics'
import type { NodeTelemetrySummary } from '@/entities/node'
import { Badge } from '@/shared/ui/badge'
import { compactIdentifier, compactUuidLabel } from '@/shared/lib/compact-identifier'
import { Button } from '@/shared/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/shared/ui/toggle-group'
import { StatisticsCheck, StatisticsSelect } from './statistics-fields'
import { useStatisticsStatusOptions } from './statistics-field-options'
import { TrafficPeriod } from './traffic-period'
import { TrafficSubscriptionFilter } from './traffic-subscription-filter'

type Props = {
  filters: RankingFilters
  patch: (change: Partial<RankingFilters>) => void
  nodes: NodeTelemetrySummary['nodes']
  locked: boolean
  hiddenCount: number
  resetHidden: () => void
  refresh: () => void
  subscription: string
  nameSubscription: (id: string, label: string) => void
}

function Grouping({ filters, patch, locked }: Props) {
  const { t } = useTranslation()
  if (locked) return <h2 className="font-semibold">{t('serverStats.traffic')}</h2>
  return <ToggleGroup type="single" size="sm" value={filters.group} aria-label={t('statisticsSections.orientation')}
    className="inline-flex h-9 rounded-lg border bg-background p-0.5 shadow-sm" onValueChange={group => {
      if (group === 'subscription' || group === 'node') patch({ group })
    }}>
    <ToggleGroupItem value="subscription" className="h-8 px-3">{t('serverStats.subscriptions')}</ToggleGroupItem>
    <ToggleGroupItem value="node" className="h-8 px-3">{t('statisticsSections.nodesDirectory')}</ToggleGroupItem>
  </ToggleGroup>
}

function Filters({ filters, patch, locked, nodes, hiddenCount, resetHidden, subscription, nameSubscription }: Props) {
  const { t } = useTranslation()
  const statuses = useStatisticsStatusOptions()
  const [choosing, setChoosing] = useState(false)
  const options = nodes.map(node => ({ value: node.node_uuid, label: node.display_name || node.node_uuid }))
  if (filters.nodeId && !options.some(o => o.value === filters.nodeId)) options.push({ value: filters.nodeId, label: filters.nodeId })
  if (choosing) return <TrafficSubscriptionFilter selected={filters.subscriptionId} back={() => setChoosing(false)}
    choose={(id, label) => {
      if (id) nameSubscription(id, label)
      patch({ subscriptionId: id, group: locked || !id ? 'subscription' : 'node' })
      setChoosing(false)
    }} />
  return <>
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{t('trafficView.filters')}</h3>
      <Button size="sm" variant="ghost" className="text-xs text-primary" onClick={() => patch({
        status: '', subscriptionId: '', ...(locked ? {} : { nodeId: '' }), include: false,
      })}>{t('reset')}</Button>
    </div>
    {!locked && <StatisticsSelect label={t('statisticsSections.node')} value={filters.nodeId}
      options={[{ value: '', label: t('statisticsSections.allNodes') }, ...options]}
      onChange={nodeId => patch({ nodeId, group: 'subscription' })} />}
    <div className="space-y-1.5">
      <span className="block text-sm font-medium">{t('statisticsSections.subscription')}</span>
      <Button variant="outline" aria-label={t('statisticsSections.subscription')} className="h-9 w-full justify-between px-3 font-normal"
        onClick={() => setChoosing(true)}>
        <span className="truncate" title={filters.subscriptionId}>{compactUuidLabel(subscription) || t('statisticsSections.all')}</span><ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
      </Button>
    </div>
    <StatisticsSelect label={t('statisticsSections.subscriptionStatus')} value={filters.status}
      onChange={status => patch({ status })} options={statuses} />
    {hiddenCount > 0 && <div className="space-y-2 border-t pt-3">
      <StatisticsCheck label={t('statisticsSections.includeHidden')} checked={filters.include} onChange={include => patch({ include })} />
      <Button size="sm" variant="ghost" onClick={resetHidden}>{t('trafficView.reset')} ({hiddenCount})</Button>
    </div>}
  </>
}

function useActiveFilters({ filters, nodes, locked, subscription, patch, hiddenCount }: Props) {
  const { t } = useTranslation()
  const statuses = useStatisticsStatusOptions()
  const node = nodes.find(n => n.node_uuid === filters.nodeId)
  const chips = []
  if (!locked && filters.nodeId) chips.push({ key: 'node', label: node?.display_name || compactIdentifier(filters.nodeId), clear: () => patch({ nodeId: '' }) })
  const name = compactUuidLabel(subscription)
  if (filters.subscriptionId) chips.push({ key: 'subscription', label: t('statisticsSections.subscription') + ' · ' + name,
    clear: () => patch({ subscriptionId: '', group: 'subscription' }) })
  if (filters.peer) chips.push({ key: 'peer', label: filters.peer.label, clear: () => patch({ peer: undefined }) })
  if (filters.status) chips.push({ key: 'status', label: statuses.find(s => s.value === filters.status)?.label, clear: () => patch({ status: '' }) })
  if (hiddenCount && filters.include) chips.push({ key: 'include', label: t('statisticsSections.includeHidden'), clear: () => patch({ include: false }) })
  return chips
}

export function RankingControls(props: Props) {
  const { t } = useTranslation()
  const chips = useActiveFilters(props)
  const count = chips.length + Number(!props.filters.include && props.hiddenCount > 0)
  return <>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <Grouping {...props} />
      <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
        <TrafficPeriod filters={props.filters} patch={props.patch} />
        <Popover>
          <PopoverTrigger asChild>
            <Button size="icon-md" variant="ghost" className="relative shrink-0 rounded-lg border" aria-label={t('trafficView.filters')}>
              <Filter />
              {count > 0 && <Badge className="absolute -end-1 -top-1 flex size-4 items-center justify-center rounded-full p-0 text-[10px]">{count}</Badge>}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="z-40 w-80 space-y-4 [&_label]:block" aria-label={t('trafficView.filters')}>
            <Filters {...props} />
          </PopoverContent>
        </Popover>
        {!props.locked && <Button variant="ghost" size="icon-md" className="shrink-0 rounded-lg border"
          aria-label={t('statisticsSections.refresh')} onClick={props.refresh}><RefreshCw /></Button>}
      </div>
    </div>
    {!!chips.length && <div className="flex flex-wrap gap-2">
      {chips.map(chip => <Button key={chip.key} title={chip.key === 'subscription' ? props.filters.subscriptionId : undefined} size="sm" variant="secondary" className="h-7 max-w-full gap-1.5 rounded-full px-3 text-xs" onClick={chip.clear}>
        <span className="truncate">{chip.label}</span><X className="size-3 shrink-0" />
      </Button>)}
    </div>}
  </>
}
