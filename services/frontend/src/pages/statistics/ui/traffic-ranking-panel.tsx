import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { nodeTelemetryQueryKey, readNodeTelemetry } from '@/entities/node'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card'
import { initialRankingFilters, type TrafficGroupBy } from '@/entities/usage-analytics'
import { noExclusions, toggleHidden } from '../model/traffic-ranking'
import { useHiddenGroups } from '../model/use-traffic-ranking'
import { RankingControls } from './traffic-ranking-controls'
import { RankingResults } from './traffic-ranking-results'

export function TrafficRankingPanel() {
  const [now, setNow] = useState(Date.now)
  const [filters, setFilters] = useState(() => initialRankingFilters(now))
  const [hidden, setHidden] = useHiddenGroups()
  const directory = useQuery({ queryKey: nodeTelemetryQueryKey, queryFn: ({ signal }) => readNodeTelemetry(signal) })
  const focus = (group: TrafficGroupBy, id: string) => setFilters(previous => ({ ...previous, [group === 'subscription' ? 'subscriptionId' : 'nodeId']: id }))
  const toggle = (group: TrafficGroupBy, id: string) => setHidden(previous => toggleHidden(previous, group, id))
  const hiddenCount = hidden.node.length + hidden.subscription.length
  return <Card><CardHeader><CardTitle>Трафик подписок по нодам</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">Измеренный Xray-трафик автономных нод по UTC-часам регистрации.
        «Отправлено» и «Получено» — со стороны подписчика. Это объём наблюдений, не биллинг и не скорость. Архив PasarGuard и диагностика BlazeCore сюда не входят.</p>
      <RankingControls key={filters.nodeId + filters.subscriptionId} filters={filters} nodes={directory.data?.nodes ?? []} patch={change => setFilters(previous => ({ ...previous, ...change }))} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setNow(Date.now())}>Обновить статистику</Button>
        {hiddenCount > 0 && <span className="text-xs">Скрытие действует в этом браузере, до 200 UUID каждого вида.</span>}
        {hiddenCount > 0 && <Button size="sm" variant="ghost" onClick={() => setHidden(noExclusions())}>Сбросить скрытые ({hiddenCount})</Button>}
      </div>
      <RankingResults key={JSON.stringify([filters, hidden])} filters={filters} hidden={hidden} toggle={toggle} focus={focus} now={now} revision={now}
        onHourly={() => setFilters(previous => ({ ...previous, period: 'hour' }))} />
    </CardContent>
  </Card>
}
