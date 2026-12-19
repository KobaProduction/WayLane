import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hslProgressColor } from './loading-bar-color'
import { advanceRouteProgress, shouldCompleteRouteProgress } from './route-progress'
import { canShowVersionBanner } from './version-banner-visibility'

test('themes use unchanged HSL sector conversion and fallback on malformed token units', () => {
  assert.deepEqual([0, 60, 120, 180, 240, 300].map(hue => hslProgressColor(hue + ' 100% 50%')), [
    'rgb(255, 0, 0)', 'rgb(255, 255, 0)', 'rgb(0, 255, 0)', 'rgb(0, 255, 255)', 'rgb(0, 0, 255)', 'rgb(255, 0, 255)',
  ])
  assert.equal(hslProgressColor(''), undefined)
})

test('normal route progress retains its conservative fake-progress cap', () => {
  assert.equal(advanceRouteProgress(20), 32.6)
  assert.equal(advanceRouteProgress(89), 90)
  assert.equal(advanceRouteProgress(90), 90)
  assert.equal(shouldCompleteRouteProgress('/nodes/cores'), true)
  assert.equal(shouldCompleteRouteProgress('/core-configurations'), true)
  assert.equal(shouldCompleteRouteProgress('/core-configurations/16'), false)
  assert.equal(shouldCompleteRouteProgress('/nodes/cores/16'), false)
  assert.equal(shouldCompleteRouteProgress('/settings/theme'), true)
  assert.equal(shouldCompleteRouteProgress('/subscriptions/access/hwid'), false)
})

test('dismissed release remains hidden for 24 hours, not when another release is available', () => {
  const dismissal = { version: '2.16.0', timestamp: 1000 }
  const deadline = dismissal.timestamp + 24 * 60 * 60 * 1000
  assert.equal(canShowVersionBanner(null, dismissal.version, deadline - 1), true)
  assert.equal(canShowVersionBanner(dismissal, dismissal.version, deadline - 1), false)
  assert.equal(canShowVersionBanner(dismissal, dismissal.version, deadline), true)
  assert.equal(canShowVersionBanner(dismissal, '2.16.1', deadline - 1), true)
})
