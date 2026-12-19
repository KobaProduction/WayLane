import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import type { RankingFilters } from '@/entities/usage-analytics'
import type { NodeTelemetrySummary } from '@/entities/node'
import { StatisticsCheck, StatisticsInput, StatisticsSelect } from './statistics-fields'
import { useStatisticsStatusOptions } from './statistics-field-options'

type Props = { filters: RankingFilters; patch: (update: Partial<RankingFilters>) => void }
type NodeChoices = { nodes: NodeTelemetrySummary['nodes'] }
const fields = 'grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4'

function WindowControls({ filters: f, patch }: Props) {
  const { t } = useTranslation()
  const windows = [
    { value: '1', label: t('statisticsSections.dayWindow') },
    { value: '7', label: t('statisticsSections.weekWindow') },
    { value: '30', label: t('statisticsSections.monthWindow') },
    { value: '90', label: t('statisticsSections.quarterWindow') },
    { value: 'today', label: t('statisticsSections.todayUtc') },
    { value: 'custom', label: t('statisticsSections.customWindow') },
    { value: 'all', label: t('statisticsSections.allTime') },
  ]
  return <>
    <StatisticsSelect label={t('statisticsSections.period')} value={f.span} options={windows}
      onChange={span => patch(span === 'today' ? { span, period: 'hour' } : { span })} />
    {f.span !== 'all' && <StatisticsSelect label={t('statisticsSections.grouping')} value={f.period}
      options={[{ value: 'day', label: t('statisticsSections.days') }, { value: 'hour', label: t('statisticsSections.hours') }]}
      onChange={period => patch({ period })} />}
    {f.span === 'custom' && <>
      <StatisticsInput label={t('statisticsSections.fromUtc')} type="datetime-local" step="3600"
        value={f.start} onChange={e => patch({ start: e.target.value })} />
      <StatisticsInput label={t('statisticsSections.toExclusiveUtc')} type="datetime-local" step="3600"
        value={f.end} onChange={e => patch({ end: e.target.value })} />
    </>}
  </>
}

const uuidPattern = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'

function rankingNodeOptions(nodes: NodeChoices['nodes'], selected: string, allNodes: string) {
  const options = nodes.map(node => ({ value: node.node_uuid, label: node.display_name || node.node_uuid }))
  if (selected && !options.some(option => option.value === selected)) options.unshift({ value: selected, label: selected })
  return [{ value: '', label: allNodes }, ...options]
}

function EntityFilters({ filters, patch, nodes }: Props & NodeChoices) {
  const { t } = useTranslation()
  const [nodeId, setNode] = useState(filters.nodeId)
  const [subscriptionId, setSubscription] = useState(filters.subscriptionId)
  return <form className={fields + ' items-end'} onSubmit={event => {
    event.preventDefault()
    patch({ nodeId: nodeId.toLowerCase(), subscriptionId: subscriptionId.toLowerCase() })
  }}>
    {!!nodes.length && <StatisticsSelect label={t('statisticsSections.node')} value={nodeId}
      options={rankingNodeOptions(nodes, nodeId, t('statisticsSections.allNodes'))} onChange={setNode} />}
    <StatisticsInput label={t('statisticsSections.subscriptionUuid')} pattern={uuidPattern} autoComplete="off"
      value={subscriptionId} onChange={e => setSubscription(e.target.value.trim())} />
    <StatisticsInput label={t('statisticsSections.nodeUuid')} pattern={uuidPattern} autoComplete="off"
      value={nodeId} onChange={e => setNode(e.target.value.trim())} />
    <Button size="sm" variant="outline" type="submit" className="justify-self-start">{t('statisticsSections.applyIds')}</Button>
  </form>
}

function RankingDimensions({ filters: f, patch }: Props) {
  const { t } = useTranslation()
  const statuses = useStatisticsStatusOptions()
  return <>
    <StatisticsSelect label={t('statisticsSections.orientation')} value={f.group}
      options={[{ value: 'subscription', label: t('statisticsSections.subscriptionsToNodes') }, { value: 'node', label: t('statisticsSections.nodesToSubscriptions') }]}
      onChange={group => patch({ group })} />
    <StatisticsSelect label={t('statisticsSections.metric')} value={f.metric} onChange={metric => patch({ metric })}
      options={[{ value: 'total_bytes', label: t('statisticsSections.total') }, { value: 'upload', label: t('statisticsSections.upload') },
        { value: 'download', label: t('statisticsSections.download') }]} />
    <StatisticsSelect label={t('statisticsSections.subscriptionStatus')} value={f.status} onChange={status => patch({ status })} options={statuses} />
  </>
}

export function RankingControls({ filters, patch, nodes }: Props & NodeChoices) {
  const { t } = useTranslation()
  return <div className="space-y-3">
    <div className={fields}>
      <WindowControls filters={filters} patch={patch} />
      <RankingDimensions filters={filters} patch={patch} />
    </div>
    <EntityFilters filters={filters} patch={patch} nodes={nodes} />
    <StatisticsCheck label={t('statisticsSections.includeHidden')} checked={filters.include} onChange={include => patch({ include })} />
  </div>
}
