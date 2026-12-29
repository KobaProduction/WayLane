import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CartesianGrid, Legend, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from 'recharts'
import { archiveObservedTraces, type ArchiveHistoryRow, type ArchiveMetric } from '@/entities/usage-analytics'
import { formatBytes } from '@/shared/lib/formatByte'
import { compactUuidLabel } from '@/shared/lib/compact-identifier'

const chartSeriesLimit = 20
type Props = {
  rows: ArchiveHistoryRow[]; nodes: { id: number | string; name: string }[]
  direction: ArchiveMetric; colorOf: (id: number | string) => string
}

function ObservedPlot({ traces, nodes, colorOf }: Pick<Props, 'nodes' | 'colorOf'> & {
  traces: ReturnType<typeof archiveObservedTraces>
}) {
  const { t, i18n } = useTranslation()
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' })
  const formatLocal = (time: number) => Number.isFinite(time) ? date.format(time) : ''
  const names = new Map(nodes.map(node => [String(node.id), node.name]))
  return <div className="h-80 w-full" role="img" aria-label={t('trafficHistory.chartLabel')}>
    <ResponsiveContainer width="100%" height="100%">
      <ScatterChart>
        <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
        <XAxis type="number" dataKey="at" domain={['dataMin', 'dataMax']} tick={{ fontSize: 10 }} minTickGap={35} tickFormatter={formatLocal} />
        <YAxis type="number" dataKey="bytes" domain={[0, 'auto']} tick={{ fontSize: 10 }} tickFormatter={value => formatBytes(value, 1)} />
        <Tooltip formatter={(value, name) => name === 'at' ? formatLocal(Number(value)) : formatBytes(Number(value), 2)} />
        <Legend formatter={label => compactUuidLabel(String(label))} />
        {traces.map(trace => <Scatter key={trace.id} name={names.get(String(trace.id)) || trace.name || '#' + trace.id}
          data={trace.samples} fill={colorOf(trace.id)} isAnimationActive={false} />)}
      </ScatterChart>
    </ResponsiveContainer>
  </div>
}

export function HistoryChart({ rows, nodes, direction, colorOf }: Props) {
  const { t } = useTranslation()
  const traces = useMemo(() => archiveObservedTraces(rows, direction), [rows, direction])
  if (!traces.length) return <p className="p-4 text-sm text-muted-foreground">{t('trafficHistory.empty')}</p>
  return <div className="space-y-2">
    {traces.length > chartSeriesLimit && <p className="text-sm text-muted-foreground">
      {t('trafficHistory.archiveChartLimit', { count: traces.length, shown: chartSeriesLimit })}
    </p>}
    <ObservedPlot traces={traces.slice(0, chartSeriesLimit)} {...{ nodes, colorOf }} />
    <p className="text-xs text-muted-foreground">{t('trafficHistory.archivePointsNote')}</p>
  </div>
}
