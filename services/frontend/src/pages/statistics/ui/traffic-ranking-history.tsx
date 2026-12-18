import { useState } from 'react'
import { Button } from '@/shared/ui/button'
import type { Bucket, Direction, TrafficRanking } from '../api/traffic-ranking'
import { byteLabel, includesCurrentDay, metricLabels } from '../model/traffic-ranking'
import { RankingChart } from './traffic-ranking-chart'

const utc = (s: string) => s.slice(0, 16).replace('T', ' ')
const PERIOD_PAGE = 100

export function RankingCoverage({ data }: { data: TrafficRanking }) {
  if (!data.sample_count || !data.coverage_start || !data.coverage_end) return <p role="status">За выбранный период нет наблюдений.</p>
  return <p className="text-xs text-muted-foreground">Часовых записей: {data.sample_count.toLocaleString('ru-RU')}.
    {' '}Первая: {utc(data.coverage_start)} UTC; конец последнего часа с данными: {utc(data.coverage_end)} UTC.
    Промежутки без записей не означают нулевой трафик.</p>
}

function ObservedIntervals({ buckets, metric }: { buckets: Bucket[]; metric: Direction }) {
  const [offset, setOffset] = useState(0)
  const last = Math.max(0, Math.floor((buckets.length - 1) / PERIOD_PAGE) * PERIOD_PAGE)
  const from = Math.min(offset, last)
  return <details className="space-y-2 text-xs">
    <summary className="cursor-pointer">Точные значения по интервалам</summary>
    <ul className="max-h-44 space-y-1 overflow-auto">{buckets.slice(from, from + PERIOD_PAGE).map(bucket => (
      <li key={bucket.period_start}>
        {utc(bucket.period_start)} UTC: {byteLabel(bucket[metric])}{bucket.incomplete && ' (неполный интервал)'}
      </li>
    ))}</ul>
    {last > 0 && <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={!from} onClick={() => setOffset(from - PERIOD_PAGE)}>Ранее</Button>
      <span>{from + 1}–{Math.min(from + PERIOD_PAGE, buckets.length)} из {buckets.length}</span>
      <Button size="sm" variant="outline" disabled={from >= last} onClick={() => setOffset(from + PERIOD_PAGE)}>Позже</Button>
    </div>}
  </details>
}

function TodayNotice({ onHourly }: { onHourly: () => void }) {
  return <div className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs">
    <p>Текущий день UTC ещё не завершён. Завершившиеся часы уже можно посмотреть отдельно.</p>
    <Button size="sm" variant="outline" onClick={onHourly}>Показать по часам</Button>
  </div>
}

export function RankingHistory({ data, metric, now, onHourly }: {
  data: TrafficRanking; metric: Direction; now: number; onHourly: () => void
}) {
  if (!data.start || !data.end) return <p className="text-xs text-muted-foreground">Для графика выберите ограниченный период.</p>
  const hint = data.period === 'day' && includesCurrentDay(data.start, data.end, now)
  return <div className="min-w-0 space-y-2">
    <p className="text-sm font-medium">Динамика трафика: {metricLabels[metric]}, {data.period === 'day' ? 'по дням' : 'по часам'}</p>
    {hint && <TodayNotice onHourly={onHourly} />}
    <RankingChart data={data} metric={metric} start={data.start} end={data.end} />
    {data.buckets.some(bucket => bucket.incomplete) && <p className="text-xs text-muted-foreground">
      Неполные интервалы учтены в суммах измерений, но не нарисованы на графике завершённых интервалов.
    </p>}
    {!!data.buckets.length && <ObservedIntervals buckets={data.buckets} metric={metric} />}
  </div>
}
