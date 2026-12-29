import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { nodeTelemetryQueryKey, readNodeTelemetry } from '@/entities/node'
import { firstPendingObservation, initialRankingFilters, oppositeTrafficGroup, type RankingFilters, type TrafficGroupBy, type TrafficRankingRow } from '@/entities/usage-analytics'
import { Card } from '@/shared/ui/card'
import { noExclusions, toggleHidden } from '../model/traffic-ranking'
import { useHiddenGroups } from '../model/use-traffic-ranking'
import type { ServerObservation } from '../model/use-node-traffic'
import { RankingControls } from './traffic-ranking-controls'
import { RankingResults } from './traffic-ranking-results'

type Props = { subscription?: string; node?: ServerObservation; checkedAt?: number | null }

export function TrafficRankingPanel({ subscription = '', node, checkedAt }: Props) {
  const { t } = useTranslation()
  const [stamp, refresh] = useState(Date.now)
  const [state, setFilters] = useState(() => initialRankingFilters(stamp, subscription))
  const [lines, setLines] = useState(false)
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [hidden, setHidden] = useHiddenGroups()
  const directory = useQuery({ queryKey: nodeTelemetryQueryKey, queryFn: ({ signal }) => readNodeTelemetry(signal), enabled: !node })
  const nodes = directory.data?.nodes ?? []
  const filters = node ? { ...state, nodeId: node.node_uuid } : state
  const patch = (change: Partial<RankingFilters>) => {
    if (change.span) refresh(Date.now())
    setFilters(previous => ({
      ...previous,
      peer: 'nodeId' in change || 'subscriptionId' in change ? undefined : previous.peer,
      ...change,
    }))
  }
  const nameSubscription = (id: string, label: string) => setLabels(prev => ({ ...prev, [id]: label }))
  const focus = (group: TrafficGroupBy, row: TrafficRankingRow) => {
    if (group === 'subscription') nameSubscription(row.id, row.name || row.id)
    patch({ [group === 'subscription' ? 'subscriptionId' : 'nodeId']: row.id, group: node ? 'subscription' : oppositeTrafficGroup(group) })
  }
  const toggle = (group: TrafficGroupBy, id: string) => setHidden(previous => toggleHidden(previous, group, id))
  const count = hidden.node.length + hidden.subscription.length
  const now = Math.max(stamp, checkedAt ?? 0)
  const pending = firstPendingObservation(filters.span, now)
  useEffect(() => {
    if (pending === null) return
    const timer = window.setTimeout(() => refresh(Date.now()), Math.max(0, pending - Date.now()) + 100)
    return () => window.clearTimeout(timer)
  }, [pending])
  const revision = [stamp, node?.total_uplink, node?.total_downlink].join('/')
  return <Card className="flex min-w-0 flex-col gap-4 p-3 sm:p-5">
    <RankingControls filters={filters} nodes={nodes} patch={patch} locked={!!node} hiddenCount={count}
      subscription={labels[state.subscriptionId] || state.subscriptionId} nameSubscription={nameSubscription}
      resetHidden={() => setHidden(noExclusions())} refresh={() => refresh(Date.now())} />
    {pending !== null ? <p role="status" className="py-12 text-center">{t('serverStats.noTraffic')}</p> :
    <RankingResults key={JSON.stringify([filters.group, filters.nodeId, filters.subscriptionId, filters.peer?.id])}
      scope={{ filters, hidden, now, revision }} lines={lines} setLines={setLines} patch={patch} node={node} toggle={toggle} focus={focus} />}
  </Card>
}
