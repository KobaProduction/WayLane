import { describe, expect, test } from 'bun:test'
import { analyticsRange, boundedHistoryRange, historyQuery, matrixQuery } from './analytics-requests'

const now = Date.parse('2026-03-01T04:35:12Z')

describe('statistics query windows', () => {
  test('makes all-time matrix independent and never substitutes an unrelated date range', () => {
    const request = {
      tab: 'subscriptions', range: new URLSearchParams(), span: 'all', period: 'day' as const,
      nodeId: '4', subscriptionUuid: '', status: 'active', chosenNodeKey: '',
      excludedNodeKey: '8,9', excludedSubscriptionKey: 'test-sub',
    }
    const matrix = matrixQuery(request)
    expect(matrix.get('all_time')).toBe('true')
    expect(matrix.has('start')).toBe(false)
    expect(matrix.get('exclude_node_ids')).toBe('8,9')
    expect(matrix.get('exclude_subscription_uuids')).toBe('test-sub')
    expect(boundedHistoryRange(new URLSearchParams(matrix), request.span, request.period)).toBeNull()
  })

  test('honors selected UTC calendar days with an exclusive end at the next midnight', () => {
    const range = analyticsRange('custom', '2026-02-01', '2026-02-02', now)
    expect(range?.get('start')).toBe('2026-02-01T00:00:00.000Z')
    expect(range?.get('end')).toBe('2026-02-03T00:00:00.000Z')
    for (const [from, to] of [['', '2026-02-01'], ['2026-02-31', '2026-03-01'], ['2026-02-04', '2026-02-02']]) {
      expect(analyticsRange('custom', from, to, now)).toBeNull()
    }
  })
})

test('archive history distinguishes all, none, and an exact subset', () => {
  const request = {
    tab: 'nodes', range: new URLSearchParams({ start: '2026-03-01T00:00:00Z' }), span: '7',
    period: 'day' as const, nodeId: '', subscriptionUuid: '', status: '',
    excludedNodeKey: '8', excludedSubscriptionKey: '',
  }
  expect(historyQuery({ ...request, chosenNodeKey: null })?.has('node_ids')).toBe(false)
  expect(historyQuery({ ...request, chosenNodeKey: '' })).toBeNull()
  expect(historyQuery({ ...request, chosenNodeKey: '2,22' })?.get('node_ids')).toBe('2,22')
  expect(historyQuery({ ...request, chosenNodeKey: '2,22' })?.get('exclude_node_ids')).toBe('8')
})
