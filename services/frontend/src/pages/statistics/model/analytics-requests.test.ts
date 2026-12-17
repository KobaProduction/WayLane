import { describe, expect, test } from 'bun:test'
import { analyticsRange, boundedHistoryRange, matrixQuery, DAY_MS } from './analytics-requests'

describe('statistics query windows', () => {
  test('keeps all-time matrix independent of the bounded chart series', () => {
    const request = {
      tab: 'subscriptions', range: analyticsRange('all', '', ''), span: 'all', period: 'day' as const,
      nodeId: '4', subscriptionUuid: '', status: 'active', chosenNodeKey: '',
      excludedNodeKey: '8,9', excludedSubscriptionKey: 'test-sub',
    }
    const matrix = matrixQuery(request)
    const series = boundedHistoryRange(new URLSearchParams(matrix), request.span, request.period)
    expect(matrix.get('all_time')).toBe('true')
    expect(matrix.has('start')).toBe(false)
    expect(series.has('all_time')).toBe(false)
    expect(series.get('period')).toBe('day')
    expect(series.get('exclude_node_ids')).toBe('8,9')
    expect(series.get('exclude_subscription_uuids')).toBe('test-sub')
    const duration = Date.parse(series.get('end')!) - Date.parse(series.get('start')!)
    expect(Math.abs(duration - 90 * DAY_MS)).toBeLessThan(1000)
  })

  test('preserves UTC day boundaries on custom ranges', () => {
    const range = analyticsRange('custom', '2026-02-01', '2026-02-02')
    expect(range.get('start')).toBe('2026-02-01T00:00:00.000Z')
    expect(range.get('end')).toBe('2026-02-02T23:59:59.000Z')
  })
})
