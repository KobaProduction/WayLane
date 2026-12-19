import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { formatBytes } from '@/shared/lib/formatByte'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card'
import { Button } from '@/shared/ui/button'
import { nodeResourceSnapshot, wssObservationState, wssSnapshotExpired, type NodeTelemetrySummary } from '@/entities/node'
import { useTelemetrySnapshotClock } from '../model/use-telemetry-snapshot-clock'
import type { useStatisticsModel } from '../model/use-statistics-model'

type Model = ReturnType<typeof useStatisticsModel>

type SnapshotProps = { checkedAt: number | null; now: number }

function ReportedNodeResources({ node }: { node: NodeTelemetrySummary['nodes'][number] }) {
  const { t } = useTranslation()
  const { cpuCores, memoryAvailable, memoryTotal, receivedAt } = nodeResourceSnapshot(node)
  const bytes = (value: number | null) => value === null ? t('nodes.workspace.unavailable') : formatBytes(value, 2)
  const receipt = receivedAt === null ? t('nodes.workspace.unavailable') : new Date(receivedAt).toLocaleString()
  return <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
    <div><dt className="inline">{t('trafficHistory.nodeMachineReportReceived')}: </dt><dd className="inline">{receipt}</dd></div>
    <div><dt className="inline">{t('trafficHistory.nodeLogicalCores')}: </dt>
      <dd className="inline">{cpuCores ?? t('nodes.workspace.unavailable')}</dd></div>
    <div><dt className="inline">{t('trafficHistory.nodeMemoryAvailable')}: </dt><dd className="inline">{bytes(memoryAvailable)}</dd></div>
    <div><dt className="inline">{t('trafficHistory.nodeMemoryTotal')}: </dt><dd className="inline">{bytes(memoryTotal)}</dd></div>
  </dl>
}

function NodeSnapshot({ node, checkedAt, now }: SnapshotProps & { node: NodeTelemetrySummary['nodes'][number] }) {
  const { t } = useTranslation()
  const wss = wssObservationState(node, checkedAt, now)
  return <div className="border-b py-3 text-sm last:border-0">
    <p className="font-medium">{node.display_name || node.node_uuid} · {t('nodes.workspace.connection.' + wss)}</p>
    <ReportedNodeResources node={node} />
    <p className="text-xs text-muted-foreground">{t('trafficHistory.nodeLastHeartbeat')}: {
      node.last_seen_at ? new Date(node.last_seen_at).toLocaleString() : t('nodes.workspace.unavailable')
    }</p>
  </div>
}

function NodeSnapshots({ summary, checkedAt }: { summary: NodeTelemetrySummary; checkedAt: number | null }) {
  const { t } = useTranslation()
  const now = useTelemetrySnapshotClock(checkedAt)
  const freshCount = wssSnapshotExpired(checkedAt, now) ? '—' : summary.fresh_wss_nodes ?? '—'
  if (!summary.nodes.length) return <p className="text-sm">{t('statisticsSections.noRegisteredNodes')}</p>
  return <div className="space-y-1">
    <p className="text-sm">{t('statisticsSections.registeredNodes', { count: summary.registered_nodes })} · {t('statisticsSections.freshWssNodes')}: <span aria-live="polite">{freshCount}</span>.</p>
    {summary.nodes.map(node => <NodeSnapshot key={node.node_uuid} {...{ node, checkedAt, now }} />)}
  </div>
}

export function NodeTelemetryReport({ model }: { model: Model }) {
  const { telemetry, telemetryError } = model
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const summary = telemetry.data
  return <Card>
      <CardHeader><CardTitle>{t('statisticsSections.nodeSnapshot')}</CardTitle>
        <CardDescription>{t('statisticsSections.nodeSnapshotScope')}</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">{t('trafficHistory.nodeResourceAvailability')}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={telemetry.isFetching} onClick={() => void telemetry.refetch()}>
            {t('statisticsSections.refreshNodeStatus')}
          </Button>
          {hasPermission(admin, 'nodes', 'read') && <Button asChild size="sm" variant="outline">
            <Link to="/nodes">{t('statisticsSections.nodesDirectory')}</Link>
          </Button>}
          {hasPermission(admin, 'nodes', 'logs') && <Button asChild size="sm" variant="ghost">
            <Link to="/nodes/logs">{t('statisticsSections.nodeLogs')}</Link>
          </Button>}
        </div>
        {telemetryError ? <p role="alert" className="text-sm text-destructive">{telemetryError}</p> :
          summary ? <NodeSnapshots summary={summary} checkedAt={telemetry.dataUpdatedAt || null} /> : <p role="status">{t('statisticsSections.loadingNodeStatus')}</p>}
      </CardContent>
    </Card>
}
