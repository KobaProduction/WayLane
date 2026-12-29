import { Link, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { canReadNodeConnections, hasPermission, isOwner, useAdmin } from '@/entities/administrator'
import { useNodePresence, wssObservationState } from '@/entities/node'
import { Button } from '@/shared/ui/button'
import { useTelemetrySnapshotClock } from '../model/use-telemetry-snapshot-clock'
import type { useStatisticsModel } from '../model/use-statistics-model'
import type { ServerObservation } from '../model/use-node-traffic'
import { StatisticsSelect } from './statistics-fields'
import { NodeResources, FleetComparison, recentReport } from './node-resources'
import { TrafficRankingPanel } from './traffic-ranking-panel'

type Model = ReturnType<typeof useStatisticsModel>
const ignoreRegistration = () => undefined

function NodeStatus({ node, checkedAt, now }: { node: ServerObservation; checkedAt: number | null; now: number }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const { i18n } = useTranslation()
  const status = wssObservationState(node, checkedAt, now)
  const time = node.machine_metrics_received_at
  const fresh = recentReport(node, checkedAt, now)
  return <>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
      <span className="flex items-center gap-2 text-foreground">
        <span className={'size-2 rounded-full ' + (status === 'recent' ? 'bg-emerald-500' : 'bg-muted-foreground')} />
        {t('nodes.workspace.connection.' + status)}
      </span>
      {time && <time dateTime={time}>{new Date(time).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' })}</time>}
      {canReadNodeConnections(admin) && <Link className="text-primary hover:underline"
        to={'/nodes/connections?node=' + node.node_uuid}>{t('connections.title')}</Link>}
    </div>
    <NodeResources key={node.node_uuid} node={node} fresh={fresh} />
    {isOwner(admin) && <TrafficRankingPanel node={node} checkedAt={checkedAt} />}
  </>
}

export function NodeTelemetryReport({ model }: { model: Model }) {
  const { telemetry, telemetryError } = model
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const client = useQueryClient()
  const live = useNodePresence(hasPermission(admin, 'nodes', 'read'), ignoreRegistration)
  const [params, setParams] = useSearchParams()
  const selected = params.get('node')
  const select = (node: string) => setParams({ node }, { replace: true })
  const nodes = live.observations ?? telemetry.data?.nodes ?? []
  const current = nodes.find(item => item.node_uuid === selected) ?? nodes[0]
  const checkedAt = live.checkedAt ?? (telemetry.dataUpdatedAt || null)
  const now = useTelemetrySnapshotClock(checkedAt)
  const refresh = () => {
    void telemetry.refetch()
    for (const key of ['node-traffic', 'node-tunnels']) void client.invalidateQueries({ queryKey: [key] })
  }
  if (!current) return <p role="status" className="text-sm">{telemetryError || t(telemetry.isPending ?
    'statisticsSections.loadingNodeStatus' : 'statisticsSections.noRegisteredNodes')}</p>
  return <div className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1 sm:max-w-sm">
        <StatisticsSelect label={t('serverStats.server')} value={current.node_uuid} onChange={select}
          options={nodes.map(node => ({ value: node.node_uuid, label: node.display_name || node.node_uuid }))} />
      </div>
      <Button variant="outline" size="icon" aria-label={t('statisticsSections.refreshNodeStatus')}
        onClick={refresh} disabled={telemetry.isFetching}><RefreshCw className="size-4" /></Button>
    </div>
    {nodes.length > 1 && <FleetComparison nodes={nodes} current={current} select={select} checkedAt={checkedAt} now={now} />}
    <NodeStatus node={current} checkedAt={checkedAt} now={now} />
  </div>
}
