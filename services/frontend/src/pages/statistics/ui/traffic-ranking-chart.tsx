import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { localInput, localMidnight } from '@/entities/usage-analytics'
import { formatBytes } from '@/shared/lib/formatByte'
import { compactUuidLabel } from '@/shared/lib/compact-identifier'
import { plotTraffic, type PlotSeries, type TrafficPlot } from '../model/traffic-plot'

type Props = { series: PlotSeries[]; start: string; end: string; hourly: boolean; lines: boolean; onDay: (start: string, end: string) => void }

const Layers = memo(function Layers({ plot, lines }: { plot: TrafficPlot; lines: boolean }) {
  return <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true" className="absolute inset-0 size-full overflow-visible">
    {plot.layers.map(layer => <g key={layer.id} fill={layer.color}>
      {lines ? <>
        <path d={layer.line} fill="none" stroke={layer.color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <path d={layer.dots} />
      </> : <path d={layer.bars} />}
      {!lines && layer.partial && <path d={layer.partial} data-incomplete="true" opacity=".55" stroke={layer.color}
        strokeWidth="1.5" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
    </g>)}
  </svg>
})

function Hover({ plot, index, hourly }: { plot: TrafficPlot; index: number; hourly: boolean }) {
  const { t } = useTranslation()
  const point = plot.points[index]
  if (!point) return null
  return <div className="pointer-events-none absolute inset-y-0 z-10 border-s border-foreground/30" style={{ left: point.x + '%' }}>
    <div role="status" className="absolute top-2 w-max max-w-48 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
      style={point.x > 50 ? { right: 5 } : { left: 5 }}>
      <p className="mb-1 font-medium">{point.label}</p>
      {point.incomplete && <p className="mb-1 text-muted-foreground">{t('trafficHistory.incomplete')}</p>}
      {plot.layers.map(layer => <div key={layer.id} className="flex items-center gap-2 py-0.5">
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: layer.color }} />
        <span className="truncate">{compactUuidLabel(layer.label)}</span>
        <b className="ms-auto whitespace-nowrap">{layer.values.has(point.time) ? formatBytes(Number(layer.values.get(point.time))) : '—'}</b>
      </div>)}
      {!hourly && <p className="mt-1 text-primary">{t('statisticsSections.hours')} ↗</p>}
    </div>
  </div>
}

function moveCursor(key: string, index: number, last: number) {
  switch (key) {
    case 'Home': return 0
    case 'End': return last
    case 'ArrowLeft': return Math.max(0, index - 1)
    case 'ArrowRight': return Math.min(last, index + 1)
    default: return null
  }
}

export function RankingChart({ series, start, end, hourly, lines, onDay }: Props) {
  const { t, i18n } = useTranslation()
  const [index, setIndex] = useState(-1)
  const plot = useMemo(() => plotTraffic(series, start, end, hourly, i18n.language), [series, start, end, hourly, i18n.language])
  const last = plot.points.length - 1
  const active = plot.points[index]
  const drill = (i: number) => {
    const point = plot.points[i]
    if (hourly || !point) return
    const from = Math.max(point.time, Date.parse(start))
    const to = Math.min(localMidnight(point.time, 1), Date.parse(end))
    onDay(localInput(from), localInput(to))
  }
  if (last < 0) return <p className="py-12 text-center text-sm text-muted-foreground">{t('trafficHistory.empty')}</p>
  return <div dir="ltr" className="relative my-4 ms-16 me-3 h-48 text-[11px] tabular-nums text-muted-foreground">
    {[0, 1, 2, 3, 4].map(tick => <div key={tick} className="absolute w-full border-t border-dashed" style={{ bottom: tick * 25 + '%' }}>
      <span className="absolute right-full -translate-y-1/2 pe-2 whitespace-nowrap">{formatBytes(plot.max * tick / 4, 1)}</span>
    </div>)}
    <div className="absolute inset-0 cursor-crosshair touch-pan-y rounded outline-offset-2 focus-visible:outline-primary"
      role="slider" aria-label={t('trafficHistory.chartLabel')} tabIndex={0} aria-valuemin={0} aria-valuemax={last}
      aria-valuenow={active ? index : 0} aria-valuetext={(active ?? plot.points[0]).label}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        drill(plot.at((event.clientX - rect.left) / rect.width * 100))
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') return drill(index)
        if (e.key === 'Escape') return setIndex(-1)
        const next = moveCursor(e.key, index, last)
        if (next === null) return
        e.preventDefault()
        setIndex(next)
      }}
      onPointerMove={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        setIndex(plot.at((event.clientX - rect.left) / rect.width * 100))
      }}
      onFocus={() => setIndex(last)} onBlur={() => setIndex(-1)} onPointerLeave={() => setIndex(-1)}>
      <Layers plot={plot} lines={lines} />
      <Hover plot={plot} index={index} hourly={hourly} />
    </div>
    <div className="absolute top-full mt-2 flex w-full justify-between">
      {plot.ticks.map((label, i) => <span key={i} className={i % 2 ? 'hidden sm:inline' : ''}>{label}</span>)}
    </div>
  </div>
}
