import { useMemo } from 'react'
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { ArchiveHistoryRow } from '@/entities/usage-analytics'
import type { Direction } from '../model/analytics-view'

export function HistoryChart({ rows, nodes, direction, colorOf }: {
  rows: ArchiveHistoryRow[]; nodes: { id: number | string; name: string }[]; direction: Direction; colorOf: (id: number | string) => string
}) {
  const chart = useMemo(() => {
    const dates = new Map<string, Record<string, string | number>>()
    const ids = new Set<number | string>()
    for (const r of rows) {
      ids.add(r.node_id)
      const p = dates.get(r.period_start) || { date: r.period_start }
      const key = 'node-' + r.node_id
      p[key] = Number(p[key] || 0) + (direction === 'total' ? r.total_bytes : r[direction] || 0) / (1024 ** 3)
      dates.set(r.period_start, p)
    }
    return { values: Array.from(dates.values()).sort((a, b) => String(a.date).localeCompare(String(b.date))),
      ids: Array.from(ids).slice(0, 20) }
  }, [rows, direction])
  if (!chart.values.length) return <p className="p-4 text-sm text-muted-foreground">Нет записей за выбранный период.</p>
  return <div className="h-80 w-full"><ResponsiveContainer width="100%" height="100%">
    <LineChart data={chart.values}>
      <CartesianGrid strokeDasharray="3 3" opacity={0.3} /><XAxis dataKey="date" tick={{ fontSize: 10 }} minTickGap={35} />
      <YAxis tick={{ fontSize: 11 }} width={50} /><Tooltip formatter={value => Number(value).toFixed(3) + ' GiB'} /><Legend />
      {chart.ids.map(id => <Line key={id} type="monotone" dot={false} connectNulls={false} dataKey={'node-' + id}
        name={nodes.find(n => n.id === id)?.name || '#' + id} stroke={colorOf(id)} strokeWidth={2} />)}
    </LineChart>
  </ResponsiveContainer></div>
}
