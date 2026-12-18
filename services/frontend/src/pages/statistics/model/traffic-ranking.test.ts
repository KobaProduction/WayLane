import { describe, expect, test } from 'bun:test'
import { rankingError } from './use-traffic-ranking'
import { type TrafficRankingBucket } from '@/entities/usage-analytics'
import { byteLabel, chartBars, loadHidden, noExclusions, readableBytes, sharePercent, toggleHidden } from './traffic-ranking'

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
    const bars = chartBars([bucket(0, '10'), bucket(2, '0'), bucket(3, '999', true)], 'upload', hour(0), hour(4), 'hour')
    expect(bars.map(x => [x.x, x.value, x.incomplete])).toEqual([[0, '10', false], [50, '0', false], [75, '999', true]])
    expect(bars.map(x => x.height)).toEqual([1, 0, 100])
    expect(chartBars([{...bucket(0, '0'), sample_count: 0}], 'upload', hour(0), hour(1), 'hour')).toEqual([])
  })
  test('shows an observed daily bin clipped to both edges of an hourly window', () => {
    const data = [{ ...bucket(0, '30', true), download: '11' }]
    expect(chartBars(data, 'download', hour(2), hour(4), 'day')).toEqual([
      { key: hour(0), value: '11', incomplete: true, height: 100, x: 0, width: 100 },
    ])
    expect(chartBars(data, 'download', hour(2), hour(4), 'hour')).toEqual([])
  })
  test('byte counts above JS safe integer are exact; shares stay bounded', () => {
    expect(byteLabel('9007199254740993').replace(/\D/g, '')).toBe('9007199254740993')
    expect(sharePercent('4503599627370497', '9007199254740993')).toBe(50)
    expect(sharePercent('0', '0')).toBe(0)
    expect(readableBytes('1073741824')).toBe('1,0 ГиБ')
  })
})

test('permission and service errors are not described as an empty period', () => {
  expect(rankingError({ status: 403 })).toContain('владельцу')
  expect(rankingError({ status: 422 })).toContain('параметры')
  expect(rankingError({ response: { status: 503 } })).toContain('обновить')
})
