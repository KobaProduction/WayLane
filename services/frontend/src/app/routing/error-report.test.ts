import assert from 'node:assert/strict'
import { test } from 'node:test'
import { routeSupportReport } from './error-report'

test('support copy never carries raw error details or the current route', () => {
  const error = {
    status: 422, message: 'synthetic-secret', stack: 'Bearer fixture-token', data: { subscription: 'fixture-uuid' },
  }
  const hash = '#/subscriptions/fixture-uuid?access=fixture-token'
  const report = routeSupportReport(error, hash, new Date('2026-01-03T13:00:00Z'))
  assert.equal(report, 'WayLane browser error\nTime: 2026-01-03T13:00:00.000Z\nRoute: dashboard\nStatus: 422')
})
