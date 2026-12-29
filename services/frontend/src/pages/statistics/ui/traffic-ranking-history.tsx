import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, ArrowUpDown, ChartColumn, ChartLine, Info } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/shared/ui/toggle-group'
import { localMidnight, type TrafficDirection, type TrafficRanking } from '@/entities/usage-analytics'
import { formatBytes } from '@/shared/lib/formatByte'
import { dailyChange, type PlotSeries } from '../model/traffic-plot'
import { RankingChart } from './traffic-ranking-chart'

type Props = {
  data: TrafficRanking
  metric: TrafficDirection
  select: (metric: TrafficDirection) => void
  now: number
  compare: PlotSeries[]
  history?: TrafficRanking
  lines: boolean
  setLines: (lines: boolean) => void
  changePeriod?: (period: TrafficRanking['period']) => void
  onDay: (start: string, end: string) => void
}

const metrics = [
  { id: 'total_bytes', key: 'total_bytes', title: 'statisticsSections.total', icon: ArrowUpDown, color: '#8b94ab' },
  { id: 'download', key: 'total_download', title: 'serverStats.download', icon: ArrowDown, color: '#448af7' },
  { id: 'upload', key: 'total_upload', title: 'serverStats.upload', icon: ArrowUp, color: '#16b9a2' },
] as const

function Totals({ data, select, metric }: Pick<Props, 'data' | 'metric' | 'select'>) {
  const { t } = useTranslation()
  return <div className="grid min-w-0 grid-cols-3 gap-1 sm:gap-3" role="group" aria-label={t('statisticsSections.metric')}>
    {metrics.map(({ id, key, title, icon: Icon, color }) =>
      <button key={id} type="button" aria-pressed={metric === id} aria-label={t(title)} title={data[key] + ' B'}
        className="rounded-lg border border-transparent p-1.5 text-start hover:bg-muted/70 aria-pressed:border-primary/30 aria-pressed:bg-primary/5 sm:px-4 sm:py-3"
        onClick={() => select(id)}>
        <span className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground sm:text-sm">
          <Icon className="size-3.5" color={color} />{t(title)}
        </span>
        <span className="mt-1 block text-sm font-semibold tabular-nums sm:text-2xl">{formatBytes(Number(data[key]), 1)}</span>
      </button>)}
  </div>
}

function ChartTools({ lines, setLines }: Pick<Props, 'lines' | 'setLines'>) {
  const { t } = useTranslation()
  return <div className="ms-auto flex items-center gap-1">
    <Popover>
      <PopoverTrigger asChild>
        <Button size="icon-md" variant="ghost" className="text-muted-foreground" aria-label={t('trafficView.notes')}><Info /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="space-y-2 text-sm">
        <p>{t('statisticsSections.measuredXrayScope')}</p>
        <p className="text-muted-foreground">{t('trafficView.missing')}</p>
      </PopoverContent>
    </Popover>
    <ToggleGroup type="single" size="sm" className="h-9 rounded-lg border bg-background p-0.5" aria-label={t('trafficView.chart')}
      value={lines ? 'lines' : 'bars'} onValueChange={value => { if (value) setLines(value === 'lines') }}>
      <ToggleGroupItem value="bars" aria-label={t('trafficView.bars')}><ChartColumn /></ToggleGroupItem>
      <ToggleGroupItem value="lines" aria-label={t('trafficView.lines')}><ChartLine /></ToggleGroupItem>
    </ToggleGroup>
  </div>
}

function Trend({ change, end }: { change: number; end: number }) {
  const { t, i18n } = useTranslation()
  const day = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short' })
  return <span className="text-xs text-muted-foreground max-sm:order-last max-sm:w-full" title={t('trafficView.change')}>
    <b className="font-medium text-foreground">{change.toLocaleString(i18n.language, { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 1 })}</b>
    {' · '}{day.format(localMidnight(end, -2))} → {day.format(localMidnight(end, -1))}
  </span>
}

export function RankingHistory({ data, metric, select, compare, now, history = data, lines, setLines, onDay, changePeriod }: Props) {
  const { t } = useTranslation()
  const series = compare.length ? compare : metrics.slice(1).filter(item => metric === 'total_bytes' || item.id === metric)
    .map(item => ({ id: item.id, label: t(item.title), metric: item.id, color: item.color, buckets: history.buckets }))
  const change = dailyChange(history, metric, now)
  return <section className="min-w-0 space-y-4">
    <Totals data={data} metric={metric} select={select} />
    {history.start && history.end && <div className="space-y-3 pb-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {changePeriod && <ToggleGroup type="single" size="sm" className="h-9 rounded-lg border bg-background p-0.5"
          aria-label={t('statisticsSections.grouping')} value={history.period}
          onValueChange={value => { if (value === 'hour' || value === 'day') changePeriod(value) }}>
          <ToggleGroupItem value="hour" className="px-2.5">{t('statisticsSections.hours')}</ToggleGroupItem>
          <ToggleGroupItem value="day" className="px-2.5">{t('statisticsSections.days')}</ToggleGroupItem>
        </ToggleGroup>}
        {change != null && !compare.length && <Trend change={change} end={Math.min(now, Date.parse(history.end))} />}
        <ChartTools lines={lines} setLines={setLines} />
      </div>
      <RankingChart series={series} start={history.start} end={history.end} hourly={history.period === 'hour'} lines={lines} onDay={onDay} />
    </div>}
  </section>
}
