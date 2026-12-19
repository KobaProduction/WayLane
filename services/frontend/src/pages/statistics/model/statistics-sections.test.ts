import { expect, test } from 'bun:test'
import { canReadStatisticsSection, defaultStatisticsPath, statisticsSection } from './statistics-sections'

test('statistics deep links resolve independent dataset sections; preferences are Settings-only', () => {
  expect(statisticsSection('/statistics/subscription-traffic')).toBe('live-usage')
  expect(statisticsSection('/statistics/subscription-archive')).toBe('subscriptions')
  expect(statisticsSection('/statistics/node-archive/')).toBe('nodes')
  expect(statisticsSection('/statistics/node-status')).toBe('telemetry')
  expect(statisticsSection('/statistics/devices')).toBe('devices')
  expect(statisticsSection('/statistics/archive-settings')).toBeNull()
  expect(statisticsSection('/settings/archive')).toBeNull()
})

test('nodes.stats can open the node snapshot but cannot see archive, rankings, or devices', () => {
  const telemetryOnly = { archive: false, telemetry: true }
  expect(defaultStatisticsPath(telemetryOnly)).toBe('/statistics/node-status')
  expect(canReadStatisticsSection('telemetry', telemetryOnly)).toBe(true)
  for (const section of ['live-usage', 'subscriptions', 'nodes', 'devices'] as const) {
    expect(canReadStatisticsSection(section, telemetryOnly)).toBe(false)
  }
  expect(defaultStatisticsPath({ archive: true, telemetry: true })).toBe('/statistics/subscription-traffic')
  expect(defaultStatisticsPath({ archive: false, telemetry: false })).toBeNull()
})
