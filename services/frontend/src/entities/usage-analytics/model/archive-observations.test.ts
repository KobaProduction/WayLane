import { expect, test } from 'bun:test'
import { archiveBucketTime, archiveComparison, archiveObservedTraces } from './archive-observations'
import type { ArchiveHistoryRow } from './archive-types'

const rows: ArchiveHistoryRow[] = [
  { node_id: 1, node_name: 'Alpha', period_start: '2026-03-01T04:00:00', total_bytes: 0, upload: 0, download: null },
  { node_id: 1, node_name: 'Alpha', period_start: '2026-03-01 06:00:00+00:00', total_bytes: 12, upload: null, download: 12 },
  { node_id: 2, node_name: 'Beta', period_start: '2026-03-01T05:00:00Z', total_bytes: 6, upload: null, download: null },
]

test('archive axis treats offset-free SQLite and MariaDB buckets as UTC', () => {
  const utc = Date.parse('2026-03-01T04:00:00Z')
  for (const value of ['2026-03-01 04:00:00', '2026-03-01T04:00:00', '2026-03-01 04:00:00+00:00']) {
    expect(archiveBucketTime(value)).toBe(utc)
  }
  expect(archiveBucketTime('2026-03-01')).toBe(Date.parse('2026-03-01T00:00:00Z'))
})

test('chart projections contain only actual observed samples; true zero survives and missing data does not become zero', () => {
  const sent = archiveObservedTraces(rows, 'upload')
  expect(sent.map(trace => [trace.id, trace.samples])).toEqual([[1, [{ at: Date.parse('2026-03-01T04:00:00Z'), bytes: 0 }]]])
  const total = archiveObservedTraces(rows, 'total')
  expect(total[0].samples).toEqual([
    { at: Date.parse('2026-03-01T04:00:00Z'), bytes: 0 }, { at: Date.parse('2026-03-01T06:00:00Z'), bytes: 12 },
  ])
  expect(archiveObservedTraces([{ ...rows[0], period_start: 'not-a-bucket' }], 'total')).toEqual([])
})

test('comparison preserves measured coverage, missing directions and explicitly chosen nodes without observations', () => {
  expect(archiveComparison(rows, [{ id: 3, name: 'No data' }])).toEqual([
    { id: 1, name: 'Alpha', intervals: 2, total: { bytes: 12, intervals: 2 },
      upload: { bytes: 0, intervals: 1 }, download: { bytes: 12, intervals: 1 } },
    { id: 2, name: 'Beta', intervals: 1, total: { bytes: 6, intervals: 1 }, upload: null, download: null },
    { id: 3, name: 'No data', intervals: 0, total: null, upload: null, download: null },
  ])
})
