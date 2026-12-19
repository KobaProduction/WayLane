const sectionByPath = {
  '/statistics/subscription-traffic': 'live-usage',
  '/statistics/subscription-archive': 'subscriptions',
  '/statistics/node-archive': 'nodes',
  '/statistics/node-status': 'telemetry',
  '/statistics/devices': 'devices',
} as const

export type StatisticsSection = typeof sectionByPath[keyof typeof sectionByPath]
export type ArchiveSection = Extract<StatisticsSection, 'subscriptions' | 'nodes' | 'devices'>

export const sectionTitles = {
  'live-usage': 'statisticsSections.subscriptionTraffic',
  subscriptions: 'statisticsSections.subscriptionArchive',
  nodes: 'statisticsSections.nodeArchive',
  telemetry: 'statisticsSections.nodeStatus',
  devices: 'statisticsSections.devices',
} as const satisfies Record<StatisticsSection, string>

export function statisticsSection(path: string): StatisticsSection | null {
  const clean = path.replace(/\/$/, '')
  return Object.prototype.hasOwnProperty.call(sectionByPath, clean) ? sectionByPath[clean as keyof typeof sectionByPath] : null
}

type ReadScope = { archive: boolean; telemetry: boolean }

export function canReadStatisticsSection(section: StatisticsSection, scope: ReadScope) {
  return section === 'telemetry' ? scope.telemetry : scope.archive
}

export function defaultStatisticsPath(scope: ReadScope) {
  if (scope.archive) return '/statistics/subscription-traffic'
  if (scope.telemetry) return '/statistics/node-status'
  return null
}
