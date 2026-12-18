import PageHeader from '@/shared/ui/page-header'
import { Separator } from '@/shared/ui/separator'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import type { DeviceStatisticsEntry } from '@/entities/usage-analytics'
import { isArchiveTab } from '../model/analytics-requests'
import type { Direction } from '../model/analytics-view'
import { useStatisticsModel } from '../model/use-statistics-model'
import { TrafficRankingPanel } from './traffic-ranking-panel'
import { HistoryChart } from './history-chart'
import { ArchiveNodeComparison } from './archive-node-comparison'
import { NodeTelemetryTab } from './node-telemetry-tab'
import { formatBytes } from '@/shared/lib/formatByte'


const fmt = (n: number) => formatBytes(n, 2)

function Group({ title, rows }: { title: string; rows: DeviceStatisticsEntry[] }) {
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
          {tab === 'subscriptions' && <option value="all">Всё время (без графика)</option>}
        </select>
      </label>
      {span === 'custom' && <>
        <label className="text-sm">С (UTC)<Input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label className="text-sm">По включительно (UTC)<Input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      </>}
      {span !== 'all' && ['subscriptions', 'nodes'].includes(tab) && <label className="text-sm">Группировка
        <select className="mt-1 block h-9 rounded border bg-background px-2" value={period} onChange={e => setPeriod(e.target.value as typeof period)}>
          <option value="hour">Часы</option><option value="day">Дни</option>
        </select>
      </label>}
      {tab !== 'devices' && <label className="flex items-center gap-2 pb-2 text-sm">
        <Checkbox checked={showExcluded} onCheckedChange={x => setShowExcluded(x === true)} />Учитывать служебные узлы и подписки
      </label>}
      <Button variant="outline" onClick={() => void refresh()} disabled={loading || !model.validRange}>{loading ? 'Загрузка…' : 'Обновить'}</Button>
    </CardContent></Card>
  )
}

const ARCHIVE_NODE_LIMIT = 20

function ArchiveNodeSelection({ catalog, chosenNodes, setChosenNodes, colorOf }: Pick<StatisticsModel, 'catalog' | 'chosenNodes' | 'setChosenNodes' | 'colorOf'>) {
  const all = chosenNodes === null
  return <div className="space-y-2">
    <div className="flex items-center gap-2">
      <Button variant={all ? 'secondary' : 'outline'} size="sm" onClick={() => setChosenNodes(null)}>Все ноды</Button>
      <Button variant={all ? 'outline' : 'secondary'} size="sm" onClick={() => setChosenNodes(previous => previous ?? [])}>Выбрать ноды</Button>
      {!all && <Button variant="ghost" size="sm" disabled={!chosenNodes.length} onClick={() => setChosenNodes([])}>Снять выбор</Button>}
    </div>
    {!all && <div className="flex flex-wrap gap-2">
      <span className="w-full text-xs text-muted-foreground">Выбрано {chosenNodes.length} из {ARCHIVE_NODE_LIMIT} возможных. {catalog.catalog_truncated && 'Справочник показан не полностью.'}</span>
      {catalog.nodes.map(node => <label key={node.id} className="flex items-center gap-2 rounded border px-2 py-1 text-sm">
        <Checkbox checked={chosenNodes.includes(node.id)} disabled={chosenNodes.length >= ARCHIVE_NODE_LIMIT && !chosenNodes.includes(node.id)}
          onCheckedChange={checked => setChosenNodes(previous => updateArchiveSelection(previous, node.id, checked === true))} />
        <span style={{ color: colorOf(node.id) }}>{node.name}</span>
      </label>)}
    </div>}
  </div>
}

function updateArchiveSelection(previous: number[] | null, id: number, checked: boolean) {
  const ids = previous ?? []
  if (!checked) return ids.filter(value => value !== id)
  return ids.length >= ARCHIVE_NODE_LIMIT ? ids : [...new Set([...ids, id])]
}

function NodeTrafficTab({ model }: { model: StatisticsModel }) {
  const { history, catalog, colorOf, metric, setMetric, chosenNodes, setChosenNodes } = model
  const selectedNodes = chosenNodes?.map(id => ({ id, name: catalog.nodes.find(node => node.id === id)?.name ?? '' })) ?? []
  return (
    <TabsContent value="nodes" className="mt-4 space-y-4">
      <Card><CardHeader><CardTitle>Исторические записи PasarGuard (архив)</CardTitle></CardHeader><CardContent className="space-y-3">
        <label className="text-sm">Показатель
          <select className="ml-2 rounded border bg-background p-2" value={metric} onChange={e => setMetric(e.target.value as Direction)}>
            <option value="total">Всего</option>
            <option value="upload" disabled={!history.direction_available}>Отправлено</option>
            <option value="download" disabled={!history.direction_available}>Получено</option>
          </select>
        </label>
        <ArchiveNodeSelection {...{ catalog, chosenNodes, setChosenNodes, colorOf }} />
        {chosenNodes?.length === 0 ? <p role="status" className="text-sm text-muted-foreground">Выберите ноды для сравнения.</p>
          : <>
            <HistoryChart rows={history.rows} nodes={catalog.nodes} direction={history.direction_available ? metric : 'total'} colorOf={colorOf} />
            <ArchiveNodeComparison history={history} selectedNodes={selectedNodes} />
          </>}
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
      <Card><CardHeader><CardTitle>Архив PasarGuard: суммарный трафик ноды и подписки</CardTitle></CardHeader><CardContent className="space-y-4">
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
        <p className="text-sm">Трафик показанных связей: <strong>{fmt(matrix.rows.reduce((sum, x) => sum + x.total_bytes, 0))}</strong></p>
        <p className="text-xs text-muted-foreground">Из существующей истории можно получить только сумму для пары подписка–нода. Upload/download подписки не сохраняются отдельно.</p>
        {model.span === 'all' && <p className="text-xs text-muted-foreground">Для графика выберите ограниченный период.</p>}
        {model.span !== 'all' && nodeId && subscriptionUuid && <p className="text-xs text-muted-foreground">Для сравнения рядов выберите только один узел или одну подписку.</p>}
        {model.span !== 'all' && Boolean(nodeId) !== Boolean(subscriptionUuid) && <div className="rounded border p-3">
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
          {groups.map(group => <details key={group.id} className="rounded border p-3">
            <summary className="flex cursor-pointer justify-between gap-3 font-medium">
              <span>{group.name}</span><span>{fmt(group.total)}</span>
            </summary>
            <div className="mt-3 space-y-1">{[...group.details].sort((a, b) => b.total - a.total).map(item =>
              <p className="flex justify-between gap-2 border-b py-1 text-sm" key={item.id}>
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
      <Card><CardHeader><CardTitle>Транзитные узлы и цвета</CardTitle></CardHeader><CardContent className="max-h-80 space-y-2 overflow-auto">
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

function ReportFeedback({ model }: { model: StatisticsModel }) {
  if (!model.validRange && isArchiveTab(model.tab)) return <p role="alert">Укажите корректные даты UTC, не более 366 дней.</p>
  if (model.error) return <p role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{model.error}</p>
  if (model.loading && !model.ready) return <p role="status">Загрузка статистики…</p>
  return null
}

function ArchivePanels({ model }: { model: StatisticsModel }) {
  const archived = isArchiveTab(model.tab)
  return <>
    {archived && <AnalyticsToolbar model={model} />}
    {archived && <ReportFeedback model={model} />}
    {model.catalogError && <p role="alert" className="text-sm text-destructive">{model.catalogError}</p>}
    {archived && (model.ready || (model.tab === 'nodes' && model.chosenNodes?.length === 0)) && !model.error && model.validRange && <>
      {(model.history.truncated || model.matrix.truncated) && <p className="text-xs text-muted-foreground">
        Часть агрегатов ограничена для производительности; уточните фильтр.
      </p>}
      <NodeTrafficTab model={model} />
      <SubscriptionTrafficTab model={model} />
      <DevicesTab model={model} />
    </>}
    {model.tab === 'filters' && model.catalogReady && !model.catalogError && <AnalyticsPreferencesTab model={model} />}
    {model.tab === 'filters' && !model.catalogReady && !model.catalogError && <p role="status">Загрузка справочника…</p>}
  </>
}

export default function Statistics() {
  const model = useStatisticsModel()
  if (!model.canReadArchive && !model.canReadTelemetry) return <p className="p-6 text-sm">Общая статистика всех подписок доступна владельцу панели.</p>
  return <div className="w-full space-y-4 pb-6">
    <PageHeader title="statistics" /><Separator />
    <div className="space-y-4 px-3 sm:px-4">
      <Tabs value={model.tab} onValueChange={model.setTab}>
        <TabsList className="h-auto flex-wrap">
          {model.canReadArchive && <TabsTrigger value="live-usage">Трафик подписок и узлов</TabsTrigger>}
          {model.canReadArchive && <TabsTrigger value="subscriptions">Архив подписок</TabsTrigger>}
          {model.canReadArchive && <TabsTrigger value="nodes">Архив узлов</TabsTrigger>}
          {model.canReadTelemetry && <TabsTrigger value="telemetry">Состояние узлов</TabsTrigger>}
          {model.canReadArchive && <TabsTrigger value="devices">Устройства</TabsTrigger>}
          {model.canReadArchive && <TabsTrigger value="filters">Настройки архива</TabsTrigger>}
        </TabsList>
        {model.canReadArchive && <TabsContent value="live-usage" className="mt-4"><TrafficRankingPanel /></TabsContent>}
        {model.canReadTelemetry && <NodeTelemetryTab model={model} />}
        {model.canReadArchive && <ArchivePanels model={model} />}
      </Tabs>
    </div>
  </div>
}
