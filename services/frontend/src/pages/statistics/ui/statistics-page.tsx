import PageHeader from '@/shared/ui/page-header'
import { Separator } from '@/shared/ui/separator'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import type { DeviceEntry } from '../api/analytics'
import type { Direction } from '../model/analytics-view'
import { useStatisticsModel } from '../model/use-statistics-model'
import { HistoryChart } from './history-chart'
import { formatBytes } from '@/shared/lib/formatByte'


const fmt = (n: number) => formatBytes(n, 2)

function Group({ title, rows }: { title: string; rows: DeviceEntry[] }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="space-y-2">
    {rows.map(x => <p key={x.name} className="flex justify-between gap-3 border-b py-1 text-sm"><span className="truncate">{x.name}</span><b>{x.count}</b></p>)}
    {!rows.length && <p className="text-sm text-muted-foreground">Нет данных.</p>}
  </CardContent></Card>
}
type StatisticsModel = ReturnType<typeof useStatisticsModel>

function AnalyticsToolbar({ model }: { model: StatisticsModel }) {
  const { span, setSpan, from, setFrom, to, setTo, tab, period, setPeriod, showExcluded, setShowExcluded, refresh, loading } = model
  return (
    <Card className="mt-4"><CardContent className="flex flex-wrap items-end gap-3 p-4">
      <label className="text-sm">Период
        <select className="mt-1 block h-9 rounded border bg-background px-2" value={span} onChange={e => setSpan(e.target.value)}>
          <option value="1">24 часа</option><option value="7">7 дней</option><option value="30">30 дней</option>
          <option value="90">90 дней</option><option value="custom">Свой</option>
          <option value="all">Всё время (матрица)</option>
        </select>
      </label>
      {span === 'custom' && <>
        <label className="text-sm">От<Input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label className="text-sm">До<Input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      </>}
      {['overview', 'nodes'].includes(tab) && <label className="text-sm">Группировка
        <select className="mt-1 block h-9 rounded border bg-background px-2" value={period} onChange={e => setPeriod(e.target.value as typeof period)}>
          <option value="hour">Часы</option><option value="day">Дни</option>
        </select>
      </label>}
      <label className="flex items-center gap-2 pb-2 text-sm">
        <Checkbox checked={showExcluded} onCheckedChange={x => setShowExcluded(x === true)} />Учитывать служебные ноды и подписок
      </label>
      <Button variant="outline" onClick={() => void refresh()} disabled={loading}>{loading ? 'Загрузка…' : 'Обновить'}</Button>
    </CardContent></Card>
  )
}

function OverviewTab({ model }: { model: StatisticsModel }) {
  const { history, autonomous, autonomousNodes, refreshAutonomous, catalog, colorOf } = model
  return (
    <TabsContent value="overview" className="mt-4 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Автономные Node', value: String(autonomous?.registered_nodes ?? '—') },
          { label: 'Node с актуальным WSS', value: String(autonomous?.fresh_wss_nodes ?? '—') },
          { label: 'Xray upload · накоплено', value: autonomous
            ? autonomousNodes.reduce((sum, n) => sum + BigInt(n.total_uplink), 0n).toLocaleString('ru-RU') + ' Б' : '—' },
          { label: 'Xray download · накоплено', value: autonomous
            ? autonomousNodes.reduce((sum, n) => sum + BigInt(n.total_downlink), 0n).toLocaleString('ru-RU') + ' Б' : '—' },
        ].map(x => <Card key={x.label}><CardContent className="p-5">
          <p className="text-sm text-muted-foreground">{x.label}</p><p className="mt-1 text-xl font-semibold">{x.value}</p>
        </CardContent></Card>)}
      </div>
      <Card><CardHeader><CardTitle>Автономные Node — телеметрия WSS</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Счётчики являются накопленными наблюдениями Xray, не текущей скоростью и не расчётом оплаты.
            Точное количество открытых VPN-сессий этот источник не измеряет.
          </p>
          <Button size="sm" variant="outline" onClick={() => void refreshAutonomous()}>
            Обновить телеметрию
          </Button>
          {autonomousNodes.map(node => <div key={node.node_uuid} className="rounded border p-3 text-sm">
            <p className="font-medium">{node.display_name} · {node.wss_fresh ? 'WSS активен' : 'WSS не подтверждён'}</p>
            <p className="text-muted-foreground text-xs">
              {node.cpu_logical_count ?? '—'} CPU ·
              RAM {node.memory_available_bytes != null ? fmt(node.memory_available_bytes) : '—'}
              / {node.memory_total_bytes != null ? fmt(node.memory_total_bytes) : '—'} ·
              последний heartbeat {node.last_seen_at ? new Date(node.last_seen_at).toLocaleString('ru-RU') : 'нет'}
            </p>
            <p className="break-all font-mono text-xs">{node.node_uuid}</p>
          </div>)}
          {autonomousNodes.length === 0 && <p className="text-sm text-muted-foreground">
            Нет доступных записей Node Registry.
          </p>}
        </CardContent></Card>
      <Card><CardHeader><CardTitle>Исторический трафик PasarGuard (архив)</CardTitle></CardHeader><CardContent>
        <HistoryChart rows={history.rows} nodes={catalog.nodes} direction="total" colorOf={colorOf} />
        <p className="text-xs text-muted-foreground">
          Это ранее накопленные данные числовых Node. Они не считаются статистикой новых UUID Node.
        </p>
      </CardContent></Card>
    </TabsContent>
  )
}

function NodeTrafficTab({ model }: { model: StatisticsModel }) {
  const { history, autonomousNodes, refreshAutonomous, catalog, colorOf, autonomousHours, metric, setMetric, chosenNodes, setChosenNodes } = model
  return (
    <TabsContent value="nodes" className="mt-4 space-y-4">
      <Card>
        <CardHeader><CardTitle>Трафик автономных Node по UTC-часам</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-muted-foreground text-xs">
            Источник: приватный Xray StatsService через WSS. Часы обозначают время
            получения показаний, а не точное время передачи каждого байта.
            Данные не являются измерением текущей скорости соединения.
          </p>
          <Button variant="outline" size="sm" onClick={() => void refreshAutonomous()}>
            Обновить историю Xray
          </Button>
          {!autonomousHours?.rows.length && <p className="text-sm text-muted-foreground">
            Данных по автономным Node пока нет.
          </p>}
          {autonomousHours?.rows.slice(0, 30).map(row => (
            <div key={row.node_uuid + row.subscription_uuid + row.bucket_start}
              className="space-y-1 border-b pb-2 text-xs">
              <p>{autonomousNodes.find(n => n.node_uuid === row.node_uuid)?.display_name ?? row.node_uuid}
                {' · '}{new Date(row.bucket_start).toLocaleString('ru-RU')}</p>
              <p className="break-all font-mono text-muted-foreground">{row.subscription_uuid}</p>
              <p>↑ {BigInt(row.uplink).toLocaleString('ru-RU')} Б ·
                {' '}↓ {BigInt(row.downlink).toLocaleString('ru-RU')} Б</p>
            </div>
          ))}
          {(autonomousHours?.rows.length ?? 0) > 30 && (
            <p className="text-muted-foreground text-xs">Показаны 30 последних записей.</p>
          )}
        </CardContent>
      </Card>
      <Card><CardHeader><CardTitle>Исторические записи PasarGuard (архив)</CardTitle></CardHeader><CardContent className="space-y-3">
        <label className="text-sm">Показатель
          <select className="ml-2 rounded border bg-background p-2" value={metric} onChange={e => setMetric(e.target.value as Direction)}>
            <option value="total">Всего</option>
            <option value="upload" disabled={!history.direction_available}>Upload</option>
            <option value="download" disabled={!history.direction_available}>Download</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          {catalog.nodes.map(node => <label key={node.id} className="flex items-center gap-2 rounded border px-2 py-1 text-sm">
            <Checkbox checked={!chosenNodes.length || chosenNodes.includes(node.id)} onCheckedChange={checked => {
              const nodes = chosenNodes.length ? chosenNodes : catalog.nodes.slice(0, 20).map(n => n.id)
              setChosenNodes(checked === true ? [...new Set([...nodes, node.id])].slice(0, 20) : nodes.filter(id => id !== node.id))
            }} /><span style={{ color: colorOf(node.id) }}>{node.name}</span>
          </label>)}
        </div>
        <HistoryChart rows={history.rows} nodes={catalog.nodes} direction={history.direction_available ? metric : 'total'} colorOf={colorOf} />
        {!history.direction_available && <p className="text-sm text-muted-foreground">
          При исключении мостовых подписок показывается только суммарный трафик, без разделения по направлениям.
        </p>}
      </CardContent></Card>
    </TabsContent>
  )
}

function SubscriptionTrafficTab({ model }: { model: StatisticsModel }) {
  const { matrix, catalog, colorOf, orientation, setOrientation, nodeId, setNodeId, subscriptionUuid, setSubscriptionUuid, status, setStatus, trafficSeries, groups } = model
  return (
    <TabsContent value="subscriptions" className="mt-4 space-y-4">
      <Card><CardHeader><CardTitle>Нода ↔ Подписка: суммарный трафик</CardTitle></CardHeader><CardContent className="space-y-4">
        <div className="flex flex-wrap gap-3 text-sm">
          <label>Просмотр
            <select className="ml-2 rounded border bg-background p-2" value={orientation} onChange={e => setOrientation(e.target.value as typeof orientation)}>
              <option value="node">Нода → подписки</option><option value="subscription">Подписка → ноды</option>
            </select>
          </label>
          <label>Нода
            <select className="ml-2 max-w-52 rounded border bg-background p-2" value={nodeId} onChange={e => setNodeId(e.target.value)}>
              <option value="">Все</option>{catalog.nodes.map(n => <option value={n.id} key={n.id}>{n.name}</option>)}
            </select>
          </label>
          <label>Подписка
            <select className="ml-2 max-w-52 rounded border bg-background p-2" value={subscriptionUuid} onChange={e => setSubscriptionUuid(e.target.value)}>
              <option value="">Все</option>{catalog.subscriptions.map(u => <option value={u.uuid} key={u.uuid}>{u.uuid}</option>)}
            </select>
          </label>
          <label>Статус
            <select className="ml-2 rounded border bg-background p-2" value={status} onChange={e => setStatus(e.target.value)}>
              <option value="">Все</option>{['active', 'disabled', 'on_hold', 'limited', 'expired'].map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        </div>
        <p className="text-sm">Трафик выбранных связей: <strong>{fmt(matrix.rows.reduce((sum, x) => sum + x.total_bytes, 0))}</strong></p>
        <p className="text-xs text-muted-foreground">Из существующей истории можно получить только сумму для пары подписка–нода. Upload/download подписки не сохраняются отдельно.</p>
        {(nodeId || subscriptionUuid) && <div className="rounded border p-3">
          <h4 className="mb-2 font-medium">
            {subscriptionUuid ? 'История подписки по нодам' : 'История ноды по подпискам'}
          </h4>
          {trafficSeries.truncated && <p className="text-xs text-amber-600">Временные данные ограничены; уточните период.</p>}
          <HistoryChart direction="total" colorOf={colorOf}
            nodes={trafficSeries.series.map(item => ({ id: item.id, name: item.name, status: '', core_id: null }))}
            rows={trafficSeries.rows.map(row => ({
              period_start: row.period_start, node_id: row.series_id,
              node_name: trafficSeries.series.find(item => item.id === row.series_id)?.name || String(row.series_id),
              total_bytes: row.total_bytes, upload: null, download: null,
            }))} />
          <p className="text-xs text-muted-foreground">Топ-12 серий по объёму, за выбранный интервал. Только суммарный трафик.</p>
        </div>}
        <div className="max-h-[34rem] space-y-2 overflow-auto">
          {groups.map(group => <details key={group.name} className="rounded border p-3">
            <summary className="flex cursor-pointer justify-between gap-3 font-medium">
              <span>{group.name}</span><span>{fmt(group.total)}</span>
            </summary>
            <div className="mt-3 space-y-1">{group.details.sort((a, b) => b.total - a.total).map(item =>
              <p className="flex justify-between gap-2 border-b py-1 text-sm" key={item.name}>
                <span>{item.name}</span><span>{fmt(item.total)}</span>
              </p>)}</div>
          </details>)}
          {!groups.length && <p className="text-sm text-muted-foreground">Нет данных по этим фильтрам.</p>}
        </div>
      </CardContent></Card>
    </TabsContent>
  )
}

function DevicesTab({ model }: { model: StatisticsModel }) {
  const { devices } = model
  return (
    <TabsContent value="devices" className="mt-4 space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        <Group title="Операционные системы" rows={devices?.systems || []} />
        <Group title="Версии систем" rows={devices?.versions || []} />
        <Group title="Модели устройств" rows={devices?.models || []} />
        <Group title="User-Agent подписок" rows={devices?.user_agents || []} />
      </div>
      <Card><CardHeader><CardTitle>Последние обновления устройств</CardTitle></CardHeader><CardContent className="max-h-80 overflow-auto">
        {devices?.recent.map((r, i) => <p className="flex flex-wrap justify-between gap-3 border-b py-2 text-sm" key={i}>
          <span>{r.subscription_uuid} · {[r.system, r.version, r.model].filter(Boolean).join(' / ')}</span>
          <span>{r.last_used_at ? new Date(r.last_used_at).toLocaleString() : 'Нет данных'}</span>
        </p>)}
        <p className="mt-2 text-xs text-muted-foreground">HWID — текущее состояние; User-Agent — обновления подписки, не VPN-сессии.</p>
      </CardContent></Card>
    </TabsContent>
  )
}

function AnalyticsPreferencesTab({ model }: { model: StatisticsModel }) {
  const { catalog, colorOf, settings, toggleNodeExclusion, setSettings, toggleSubscriptionExclusion } = model
  return (
    <TabsContent value="filters" className="mt-4 space-y-4">
      <Card><CardHeader><CardTitle>Транзитные ноды и цвета</CardTitle></CardHeader><CardContent className="max-h-80 space-y-2 overflow-auto">
        {catalog.nodes.map(n => <div className="flex items-center justify-between gap-2 border-b py-2" key={n.id}>
          <span className="text-sm">{n.name}</span><div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={!settings.excludedNodes.includes(n.id)}
              onCheckedChange={x => toggleNodeExclusion(n.id, x === true)} />Учитывать</label>
            <input aria-label={'Цвет ' + n.name} type="color" value={colorOf(n.id)}
              onChange={e => setSettings(old => ({ ...old, colors: { ...old.colors, [n.id]: e.target.value } }))} />
          </div>
        </div>)}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Мостовые подписки</CardTitle></CardHeader><CardContent className="max-h-80 space-y-2 overflow-auto">
        {catalog.subscriptions.map(u => <div className="flex justify-between gap-3 border-b py-2" key={u.uuid}>
          <span className="text-sm">{u.uuid}</span><label className="flex items-center gap-2 text-sm">
            <Checkbox checked={!settings.excludedSubscriptions.includes(u.uuid)}
              onCheckedChange={x => toggleSubscriptionExclusion(u.uuid, x === true)} />Учитывать
          </label>
        </div>)}
      </CardContent></Card>
      <p className="text-xs text-muted-foreground">Фильтры и цвета сохраняются в браузере, а не в базе панели. Сбор данных не меняется.</p>
    </TabsContent>
  )
}

export default function Statistics() {
  const model = useStatisticsModel()
  const { canRead, tab, setTab, error, history, matrix } = model
  if (!canRead) return <p className="p-6 text-sm">Общая статистика всех подписок доступна владельцу панели.</p>
  return <div className="w-full space-y-4 pb-6">
    <PageHeader title="statistics" description="monitorServers" /><Separator />
    <div className="space-y-4 px-3 sm:px-4">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="overview">Общая</TabsTrigger>
          <TabsTrigger value="nodes">Ноды и архив</TabsTrigger>
          <TabsTrigger value="subscriptions">Трафик подписок</TabsTrigger>
          <TabsTrigger value="devices">Устройства</TabsTrigger>
          <TabsTrigger value="filters">Фильтры и цвета</TabsTrigger>
        </TabsList>
        <AnalyticsToolbar model={model} />
        {error && <p className="rounded border border-destructive p-3 text-sm text-destructive">{error}</p>}
        {(history.truncated || matrix.truncated) && <p className="text-xs text-muted-foreground">Часть агрегатов ограничена для производительности; уточните фильтр.</p>}
        <OverviewTab model={model} />
        <NodeTrafficTab model={model} />
        <SubscriptionTrafficTab model={model} />
        <DevicesTab model={model} />
        <AnalyticsPreferencesTab model={model} />
      </Tabs>
    </div>
  </div>
}
