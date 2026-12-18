import { describe, expect, test } from 'bun:test'
import { rankingError } from './use-traffic-ranking'
import type { Bucket } from '../api/traffic-ranking'
import { byteLabel, chartBars, includesCurrentDay, initialFilters, loadHidden, noExclusions, PAGE_SIZE, readableBytes, rankingQuery, sharePercent, toggleHidden } from './traffic-ranking'

const now = Date.parse('2026-03-01T04:35:12Z')
const defaults = initialFilters(now)
const S = '10000000-0000-4000-8000-000000000001'
const N = '20000000-0000-4000-8000-000000000002'
const query = (filters = defaults, parent?: string, hidden = noExclusions()) =>
  new URLSearchParams(rankingQuery(filters, hidden, PAGE_SIZE, now, parent)!)

describe('observed UUID usage requests', () => {
  test('ranks the whole database by the selected metric before paging and drilling', () => {
    const parent = query({ ...defaults, metric: 'upload', status: 'active' }, S)
    expect(parent.get('group_by')).toBe('node')
    expect(parent.get('subscription_uuid')).toBe(S)
    expect(parent.get('sort')).toBe('upload')
    expect(parent.get('offset')).toBe(String(PAGE_SIZE))
    expect(parent.get('status')).toBe('active')
    expect(query({ ...defaults, group: 'node' }, N).get('node_uuid')).toBe(N)
    expect(query({ ...defaults, nodeId: N, subscriptionId: S }, S).get('node_uuid')).toBe(N)
  })
  test('aligns presets to UTC hours, and allows all-time without arbitrary start/end', () => {
    expect(query().get('start')).toBe('2026-02-22T05:00:00.000Z')
    expect(query().get('end')).toBe('2026-03-01T05:00:00.000Z')
    const all = query({ ...defaults, span: 'all' })
    expect(all.get('all_time')).toBe('true')
    expect(all.has('end')).toBe(false)
  })
  test('Today starts at UTC midnight, unlike the last 24 rolling hours', () => {
    const today = query({ ...defaults, span: 'today', period: 'hour' })
    expect(today.get('start')).toBe('2026-03-01T00:00:00.000Z')
    expect(today.get('end')).toBe('2026-03-01T05:00:00.000Z')
    expect(today.get('period')).toBe('hour')
    expect(includesCurrentDay(today.get('start')!, today.get('end')!, now)).toBe(true)
    expect(includesCurrentDay('2026-02-28T00:00:00Z', today.get('start')!, now)).toBe(false)
  })
  test('uses half-open exact custom hours; rejects impossible, reversed or excessive ranges', () => {
    const custom = { ...defaults, span: 'custom', start: '2026-01-02T03:00', end: '2026-01-02T04:00' }
    expect(query(custom).get('end')).toBe('2026-01-02T04:00:00.000Z')
    for (const end of [custom.start, '', '2026-01-02T04:31', '2029-01-02T04:00']) {
      expect(rankingQuery({ ...custom, end }, noExclusions(), 0, now)).toBeNull()
    }
  })
  test('temporary inclusion does not destroy persistent explicit UUID exclusions', () => {
    const hidden = toggleHidden(toggleHidden(noExclusions(), 'node', N), 'subscription', S)
    expect(loadHidden(JSON.stringify(hidden))).toEqual(hidden)
    expect(loadHidden('{"node":[12,"not-an-id"]}')).toEqual(noExclusions())
    expect(query(defaults, undefined, hidden).get('exclude_node_uuids')).toBe(N)
    expect(query({ ...defaults, include: true }, undefined, hidden).has('exclude_subscription_uuids')).toBe(false)
    expect(toggleHidden(hidden, 'node', N).subscription).toEqual([S])
  })
})
describe('honest history', () => {
  const hour = (n: number) => '2026-01-02T0' + n + ':00:00Z'
  const bucket = (n: number, total: string, incomplete = false): Bucket => ({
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
