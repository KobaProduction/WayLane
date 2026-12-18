import type { Direction, TrafficRanking } from '../api/traffic-ranking'
import { byteLabel, chartBars, readableBytes } from '../model/traffic-ranking'

const fmtUtc = (value: string) => value.slice(0, 16).replace('T', ' ')
const ticks = [0, 25, 50, 75, 100]

function HistoryPlot({ bars }: { bars: ReturnType<typeof chartBars> }) {
  return <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img"
    aria-label="График объёма трафика по завершённым интервалам UTC"
    className="h-52 w-full overflow-visible rounded border bg-muted/20 text-primary sm:h-64">
    {ticks.slice(1, -1).map(y => <line key={y} x1={0} x2={100} y1={y} y2={y}
      stroke="currentColor" strokeOpacity={0.19} vectorEffect="non-scaling-stroke" />)}
    {bars.map(bar => {
      const height = bar.value === '0' ? 0.6 : Math.max(0.6, bar.height)
      return <rect key={bar.key} data-measured-zero={bar.value === '0' || undefined}
        x={bar.x} y={100 - height} width={bar.width * 0.88} height={height} fill="currentColor">
        <title>{fmtUtc(bar.key)} UTC: {byteLabel(bar.value)}</title>
      </rect>
    })}
  </svg>
}

function ByteAxis({ max }: { max: bigint }) {
  return <div aria-hidden="true" className="flex flex-col justify-between pb-px text-right text-xs text-muted-foreground">
    {ticks.map(tick => <span className="whitespace-nowrap" key={tick}>{readableBytes(String(max * BigInt(100 - tick) / 100n))}</span>)}
  </div>
}

function TimeAxis({ start, end }: { start: string; end: string }) {
  return <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
    <time dateTime={start}>{fmtUtc(start)} UTC</time>
    <time dateTime={end}>{fmtUtc(end)} UTC</time>
  </div>
}

export function RankingChart({ data, metric, start, end }: {
  data: TrafficRanking; metric: Direction; start: string; end: string
}) {
  const bars = chartBars(data.buckets, metric, start, end, data.period)
  if (!bars.length) return <p className="text-sm text-muted-foreground">Нет завершённых интервалов с наблюдениями для графика.</p>
  const max = bars.reduce((largest, bar) => BigInt(bar.value) > largest ? BigInt(bar.value) : largest, 0n)
  return <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-stretch gap-x-2 gap-y-2 sm:gap-x-3">
    <ByteAxis max={max} />
    <HistoryPlot bars={bars} />
    <div />
    <TimeAxis start={start} end={end} />
  </div>
}
