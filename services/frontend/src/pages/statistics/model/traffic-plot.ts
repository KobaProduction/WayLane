import { localMidnight, HOUR_MS as HOUR, type TrafficDirection, type TrafficRanking, type TrafficRankingBucket } from '@/entities/usage-analytics'

const DAY = 24 * HOUR
export type PlotSeries = { id: string; label: string; color: string; metric: TrafficDirection; buckets: TrafficRankingBucket[] }
type Point = { x: number; left: number; right: number; time: number; label: string; incomplete: boolean }
export type TrafficPlot = ReturnType<typeof plotTraffic>

export function dailyChange(data: TrafficRanking, metric: TrafficDirection, now: number) {
  if (data.period !== 'day') return null
  const days = data.buckets.filter(b => b.sample_count && !b.incomplete && localMidnight(Date.parse(b.period_start), 1) <= now)
  const [before, after] = days.slice(-2)
  const lastDay = localMidnight(Math.min(now, data.end ? Date.parse(data.end) : now), -1)
  if (!after || !Number(before[metric]) || Date.parse(after.period_start) !== lastDay || Date.parse(before.period_start) !== localMidnight(lastDay, -1)) return null
  return Number(after[metric]) / Number(before[metric]) - 1
}

function positions(series: PlotSeries[], from: number, to: number, step: number, locale: string) {
  const format = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric',
    ...(step === HOUR ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}) })
  const times = new Map<number, Point>()
  for (const { buckets } of series) {
    for (const bucket of buckets) {
      const time = Date.parse(bucket.period_start)
      if (!bucket.sample_count || time >= to || times.has(time)) continue
      const end = step === HOUR ? time + HOUR : localMidnight(time, 1)
      if (end <= from) continue
      const left = Math.max(0, (time - from) / (to - from) * 100)
      const right = Math.min(100, (end - from) / (to - from) * 100)
      times.set(time, { time, x: (left + right) / 2, left, right, label: format.format(time), incomplete: bucket.incomplete })
    }
  }
  return Array.from(times.values()).sort((a, b) => a.time - b.time)
}

function drawSeries(values: Map<number, string>, points: Point[], max: number, index: number, count: number) {
  let bars = '', line = '', partial = '', dots = ''
  let edge = -1
  for (const point of points) {
    const raw = values.get(point.time)
    if (raw === undefined) continue
    const width = Math.min(90, (point.right - point.left) * 8) / count
    const x = point.x * 10
    const height = Math.max(1, Number(raw) / max * 200)
    const y = 200 - height
    const rect = 'M' + (x + (index - count / 2) * width) + ',' + y + 'h' + width * .92 + 'v' + height + 'h-' + width * .92 + 'Z'
    if (point.incomplete) partial += rect
    else bars += rect
    line += (edge === point.left ? 'L' : 'M') + x + ',' + y
    if (points.length <= 90 || edge !== point.left) dots += 'M' + x + ',' + y + 'm-3,0a3,3 0 1,0 6,0a3,3 0 1,0 -6,0'
    edge = point.right
  }
  return { bars, line, partial, dots }
}

function lookup(points: Point[], x: number) {
  let low = 0, high = points.length - 1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    if (x < points[mid].left) high = mid - 1
    else if (x > points[mid].right) low = mid + 1
    else return mid
  }
  return -1
}

export function plotTraffic(series: PlotSeries[], start: string, end: string, hourly: boolean, locale: string) {
  const from = Date.parse(start), to = Date.parse(end)
  const points = positions(series, from, to, hourly ? HOUR : DAY, locale)
  let max = 1
  const rows = series.map(({ id, color, label, buckets, metric }) => {
    const values = new Map<number, string>()
    for (const bucket of buckets) {
      if (!bucket.sample_count) continue
      values.set(Date.parse(bucket.period_start), bucket[metric])
      max = Math.max(max, Number(bucket[metric]))
    }
    return { id, color, label, values }
  })
  const layers = rows.map((row, i) => ({ ...row, ...drawSeries(row.values, points, max, i, rows.length) }))
  const format = new Intl.DateTimeFormat(locale, to - from <= DAY ?
    { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : { month: 'short', day: 'numeric' })
  const ticks = Array.from({ length: 5 }, (_, i) => format.format(from + (to - from) * i / 4))
  return { layers, max, ticks, points, at: (x: number) => lookup(points, x) }
}
