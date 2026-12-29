import { describe, expect, test } from 'bun:test'
import { firstPendingObservation, initialRankingFilters, rankingQuery, RANKING_PAGE_SIZE, type RankingExclusions } from './ranking-request'

const now = Date.parse('2026-03-01T04:35:12Z')
const defaults = initialRankingFilters(now)
const S = '10000000-0000-4000-8000-000000000001'
const N = '20000000-0000-4000-8000-000000000002'
const query = (filters = defaults, parent?: string, hidden: RankingExclusions = { node: [], subscription: [] }) =>
  new URLSearchParams(rankingQuery(filters, hidden, RANKING_PAGE_SIZE, now, parent)!)

describe('observed UUID usage requests', () => {
  test('subscription detail opens a seven-day server report even for a hidden subscription', () => {
    const focused = initialRankingFilters(now, S)
    const params = query(focused, undefined, { node: [N], subscription: [S] })
    expect(params.get('subscription_uuid')).toBe(S)
    expect(params.get('group_by')).toBe('node')
    expect(params.has('exclude_subscription_uuids')).toBe(false)
    expect(focused.span).toBe('7')
    expect(initialRankingFilters(now, 'bad')).toEqual(defaults)
  })
  test('ranks the whole database by the selected metric before paging and drilling', () => {
    const parent = query({ ...defaults, metric: 'upload', status: 'active' }, S)
    expect(parent.get('group_by')).toBe('node')
    expect(parent.get('subscription_uuid')).toBe(S)
    expect(parent.get('sort')).toBe('upload')
    expect(parent.get('offset')).toBe(String(RANKING_PAGE_SIZE))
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
  test('Today waits for the first observation in a fractional offset zone', () => {
    const zone = process.env.TZ
    try {
      process.env.TZ = 'Asia/Kolkata'
      const today = { ...defaults, span: 'today' }
      const midnight = Date.parse('2026-03-19T18:30:00Z')
      const hidden = { node: [], subscription: [] }
      expect(firstPendingObservation(today.span, midnight + 600000)).toBe(midnight + 1800000)
      expect(firstPendingObservation(today.span, midnight + 1800000)).toBeNull()
      expect(rankingQuery(today, hidden, 0, midnight + 600000)).toBeNull()
      const query = rankingQuery(today, hidden, 0, midnight + 1800000)
      expect(new URLSearchParams(query!).get('start')).toBe('2026-03-19T19:00:00.000Z')
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })
  test('Today uses the browser calendar and passes its zone for day buckets', () => {
    const today = query({ ...defaults, span: 'today', period: 'hour' })
    const midnight = new Date(now)
    midnight.setHours(0, 0, 0, 0)
    const first = Math.ceil(midnight.getTime() / 3600000) * 3600000
    expect(today.get('start')).toBe(new Date(first).toISOString())
    expect(query().get('timezone')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    expect(today.has('timezone')).toBe(false)
    expect(today.get('end')).toBe('2026-03-01T05:00:00.000Z')
    expect(today.get('period')).toBe('hour')
  })
  test('uses half-open exact custom hours; rejects impossible, reversed or excessive ranges', () => {
    const custom = { ...defaults, span: 'custom', start: '2026-01-02T03:00', end: '2026-01-02T04:00' }
    const endTime = Date.parse(custom.end)
    expect(query(custom).get('end')).toBe(new Date(Math.ceil(endTime / 3600000) * 3600000).toISOString())
    for (const end of [custom.start, '', '2026-01-02T04:31', '2029-01-02T04:00']) {
      expect(rankingQuery({ ...custom, end }, { node: [], subscription: [] }, 0, now)).toBeNull()
    }
  })
  test('emits the exact HTTP query and omits temporarily excluded UUIDs when requested', () => {
    const hidden = { node: [N], subscription: [S] }
    const exact = rankingQuery({ ...defaults, span: 'all', nodeId: N, status: 'active' }, hidden, 25, now)
    expect(exact).toBe('group_by=subscription&sort=total_bytes&period=day&limit=25&offset=25&all_time=true&node_uuid='
      + N + '&status=active&exclude_subscription_uuids=' + S + '&exclude_node_uuids=' + N)
    expect(query({ ...defaults, include: true }, undefined, hidden).has('exclude_subscription_uuids')).toBe(false)
  })
})
