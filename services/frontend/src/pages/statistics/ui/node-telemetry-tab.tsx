import { Link } from 'react-router'
import { formatBytes } from '@/shared/lib/formatByte'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card'
import { Button } from '@/shared/ui/button'
import { TabsContent } from '@/shared/ui/tabs'
import type { NodeTelemetrySummary } from '@/entities/node'
import type { useStatisticsModel } from '../model/use-statistics-model'

type Model = ReturnType<typeof useStatisticsModel>

function NodeSnapshots({ summary }: { summary: NodeTelemetrySummary }) {
  if (!summary.nodes.length) return <p className="text-sm">Нет зарегистрированных автономных узлов.</p>
  return <div className="space-y-2">
    <p className="text-sm">Зарегистрировано: {summary.registered_nodes}. С актуальной связью WSS: {summary.fresh_wss_nodes}.</p>
    {summary.nodes.map(node => <div key={node.node_uuid} className="rounded border p-3 text-sm">
      <p className="font-medium">{node.display_name || node.node_uuid} · {node.wss_fresh ? 'WSS активен' : 'Связь WSS не подтверждена'}</p>
      <p className="text-xs text-muted-foreground">
        {node.cpu_logical_count ?? '—'} CPU · RAM {node.memory_available_bytes != null ? formatBytes(node.memory_available_bytes, 2) : '—'}
        / {node.memory_total_bytes != null ? formatBytes(node.memory_total_bytes, 2) : '—'} · последнее сообщение {node.last_seen_at ? new Date(node.last_seen_at).toLocaleString('ru-RU') : 'не получено'}
      </p>
    </div>)}
  </div>
}

export function NodeTelemetryTab({ model }: { model: Model }) {
  const { telemetry, telemetryError } = model
  const summary = telemetry.data
  return <TabsContent value="telemetry" className="mt-4">
    <Card>
      <CardHeader><CardTitle>Состояние автономных узлов</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">Снимок регистрации и последних сообщений WSS, не трафик за период.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={telemetry.isFetching} onClick={() => void telemetry.refetch()}>
            Обновить состояние
          </Button>
          <Button asChild size="sm" variant="outline"><Link to="/nodes">Автономные узлы</Link></Button>
          <Button asChild size="sm" variant="ghost"><Link to="/nodes/logs">Телеметрия и журналы</Link></Button>
        </div>
        {telemetryError ? <p role="alert" className="text-sm text-destructive">{telemetryError}</p> :
          summary ? <NodeSnapshots summary={summary} /> : <p role="status">Загрузка состояния узлов…</p>}
      </CardContent>
    </Card>
  </TabsContent>
}
