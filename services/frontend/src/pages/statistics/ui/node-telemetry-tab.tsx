import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { formatBytes } from '@/shared/lib/formatByte'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card'
import { Button } from '@/shared/ui/button'
import { TabsContent } from '@/shared/ui/tabs'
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
  return <div className="rounded border p-3 text-sm">
    <p className="font-medium">{node.display_name || node.node_uuid} · {t('nodes.workspace.connection.' + wss)}</p>
    <ReportedNodeResources node={node} />
    <p className="text-xs text-muted-foreground">{t('trafficHistory.nodeLastHeartbeat')}: {
      node.last_seen_at ? new Date(node.last_seen_at).toLocaleString() : t('nodes.workspace.unavailable')
    }</p>
  </div>
}

function NodeSnapshots({ summary, checkedAt }: { summary: NodeTelemetrySummary; checkedAt: number | null }) {
  const now = useTelemetrySnapshotClock(checkedAt)
  const freshCount = wssSnapshotExpired(checkedAt, now) ? '—' : summary.fresh_wss_nodes ?? '—'
  if (!summary.nodes.length) return <p className="text-sm">Нет зарегистрированных автономных узлов.</p>
  return <div className="space-y-2">
    <p className="text-sm">Зарегистрировано на момент снимка: {summary.registered_nodes}. Со свежим отчётом WSS: <span aria-live="polite">{freshCount}</span>.</p>
    {summary.nodes.map(node => <NodeSnapshot key={node.node_uuid} {...{ node, checkedAt, now }} />)}
  </div>
}

export function NodeTelemetryTab({ model }: { model: Model }) {
  const { telemetry, telemetryError } = model
  const { t } = useTranslation()
  const summary = telemetry.data
  return <TabsContent value="telemetry" className="mt-4">
    <Card>
      <CardHeader><CardTitle>Состояние автономных узлов</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">Снимок регистрации и последних сообщений WSS, не трафик за период.</p>
        <p className="text-sm text-muted-foreground">{t('trafficHistory.nodeResourceAvailability')}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={telemetry.isFetching} onClick={() => void telemetry.refetch()}>
            Обновить состояние
          </Button>
          <Button asChild size="sm" variant="outline"><Link to="/nodes">Автономные узлы</Link></Button>
          <Button asChild size="sm" variant="ghost"><Link to="/nodes/logs">Телеметрия и журналы</Link></Button>
        </div>
        {telemetryError ? <p role="alert" className="text-sm text-destructive">{telemetryError}</p> :
          summary ? <NodeSnapshots summary={summary} checkedAt={telemetry.dataUpdatedAt || null} /> : <p role="status">Загрузка состояния узлов…</p>}
      </CardContent>
    </Card>
  </TabsContent>
}
