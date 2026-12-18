import type { ArchiveHistoryRow } from './archive-types'

export type ArchiveMetric = 'total' | 'upload' | 'download'
type SeriesId = ArchiveHistoryRow['node_id']
type ArchiveSource = { id: SeriesId; name: string }
type ArchiveSample = { at: number; bytes: number }
export type ArchiveAmount = { bytes: number; intervals: number }
export type ArchiveComparison = ArchiveSource & {
  intervals: number; total: ArchiveAmount | null; upload: ArchiveAmount | null; download: ArchiveAmount | null
}

type SourceBuckets = ArchiveSource & { readings: Map<ArchiveMetric, Map<number, number>>; observedAt: Set<number> }
const metrics: ArchiveMetric[] = ['total', 'upload', 'download']

/** SQLite/MySQL omit UTC offsets; PostgreSQL may include them. Never use browser-local time. */
export function archiveBucketTime(value: string) {
  const utc = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00Z' : value.replace(' ', 'T')
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(utc) ? utc : utc + 'Z')
}

function sourceBuckets(id: SeriesId, name: string): SourceBuckets {
  return { id, name, readings: new Map(), observedAt: new Set() }
}

function addSourceObservation(source: SourceBuckets, row: ArchiveHistoryRow, at: number) {
  const readings = { ...row, total: row.total_bytes }
  for (const metric of metrics) {
    const value = readings[metric]
    if (value == null || !Number.isFinite(value) || value < 0) continue
    const points = source.readings.get(metric) ?? new Map<number, number>()
    points.set(at, (points.get(at) ?? 0) + value)
    source.readings.set(metric, points)
    source.observedAt.add(at)
  }
}

function measuredSources(rows: readonly ArchiveHistoryRow[], choices: readonly ArchiveSource[]) {
  const sources = new Map(choices.map(source => [String(source.id), sourceBuckets(source.id, source.name)]))
  for (const row of rows) {
    const at = archiveBucketTime(row.period_start)
    if (!Number.isFinite(at)) continue
    const id = String(row.node_id)
    const source = sources.get(id) ?? sourceBuckets(row.node_id, row.node_name)
    if (!source.name) source.name = row.node_name
    addSourceObservation(source, row, at)
    sources.set(id, source)
  }
  return [...sources.values()]
}

function observedAmount(points: Map<number, number> | undefined): ArchiveAmount | null {
  if (!points?.size) return null
  return { bytes: [...points.values()].reduce((sum, bytes) => sum + bytes, 0), intervals: points.size }
}

export function archiveComparison(rows: readonly ArchiveHistoryRow[], selected: readonly ArchiveSource[] = []): ArchiveComparison[] {
  return measuredSources(rows, selected).map(source => ({
    id: source.id, name: source.name, intervals: source.observedAt.size,
    total: observedAmount(source.readings.get('total')), upload: observedAmount(source.readings.get('upload')),
    download: observedAmount(source.readings.get('download')),
  })).sort((a, b) => (b.total?.bytes ?? -1) - (a.total?.bytes ?? -1) || a.name.localeCompare(b.name))
}

export function archiveObservedTraces(rows: readonly ArchiveHistoryRow[], metric: ArchiveMetric) {
  const byVolume = measuredSources(rows, []).flatMap(source => {
    const points = source.readings.get(metric)
    const amount = observedAmount(points)
    if (!points || !amount) return []
    const samples: ArchiveSample[] = [...points].sort(([a], [b]) => a - b).map(([at, bytes]) => ({ at, bytes }))
    return [{ id: source.id, name: source.name, samples, bytes: amount.bytes }]
  })
  return byVolume.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
}
