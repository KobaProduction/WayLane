import { describe, expect, test } from 'bun:test'
import { rankingError } from './use-traffic-ranking'
import { type TrafficRankingBucket } from '@/entities/usage-analytics'
import { plotTraffic } from './traffic-plot'
import { loadHidden, noExclusions, sharePercent, toggleHidden } from './traffic-ranking'

test('local hidden-group preferences accept only explicit UUIDs and preserve other groups', () => {
  const subscription = '10000000-0000-4000-8000-000000000001'
  const node = '20000000-0000-4000-8000-000000000002'
  const hidden = toggleHidden(toggleHidden(noExclusions(), 'node', node), 'subscription', subscription)
  expect(loadHidden(JSON.stringify(hidden))).toEqual(hidden)
  expect(loadHidden('{"node":[12,"not-an-id"]}')).toEqual(noExclusions())
  expect(toggleHidden(hidden, 'node', node).subscription).toEqual([subscription])
})

describe('honest history', () => {
  const hour = (n: number) => '2026-01-02T0' + n + ':00:00Z'
  const bucket = (n: number, total: string, incomplete = false): TrafficRankingBucket => ({
    period_start: hour(n), total_bytes: total, upload: total, download: '0', sample_count: 1, incomplete,
  })
  test('observed partial buckets appear distinctly; unobserved gaps are not zero', () => {
    const rows = [bucket(0, '10'), bucket(2, '0'), bucket(3, '999', true), { ...bucket(1, '12'), sample_count: 0 }]
    const plot = plotTraffic([{ id: 'a', color: '', label: '', buckets: rows, metric: 'upload' }], hour(0), hour(4), true, 'en')
    expect(plot.points.map(x => [x.left, x.incomplete])).toEqual([[0, false], [50, false], [75, true]])
    expect(plot.at(37)).toBe(-1)
    expect(plot.layers[0].values.get(Date.parse(hour(2)))).toBe('0')
    expect(plot.layers[0].line.match(/M/g)).toHaveLength(2)
  })
  test('shows an observed daily bin clipped to both edges of an hourly window', () => {
    const localHour = (h: number) => new Date(2026, 0, 2, h).toISOString()
    const buckets = [{ ...bucket(0, '30', true), period_start: localHour(0), download: '11' }]
    const plot = plotTraffic([{ id: 'a', color: '', label: '', buckets, metric: 'download' }], localHour(2), localHour(4), false, 'en')
    expect(plot.points[0]).toMatchObject({ left: 0, right: 100, incomplete: true })
    expect(plot.max).toBe(11)
  })
  test('shares stay bounded with byte counts above JS safe integer', () => {
    expect(sharePercent('4503599627370497', '9007199254740993')).toBe(50)
    expect(sharePercent('0', '0')).toBe(0)
  })
})

test('permission and service errors are not described as an empty period', () => {
  expect(rankingError({ status: 403 })).toBe('trafficView.denied')
  expect(rankingError({ status: 422 })).toBe('trafficView.badFilters')
  expect(rankingError({ response: { status: 503 } })).toBe('serverStats.error')
})
