import { hasPermission, isOwner } from '@/entities/administrator'
import type { AdminDetails } from '@/shared/api/generated'

export const statisticsSections = [
  { id: 'subscriptionTraffic', path: '/statistics/subscription-traffic', title: 'statisticsSections.subscriptionTraffic' },
  { id: 'subscriptionArchive', path: '/statistics/subscription-archive', title: 'statisticsSections.subscriptionArchive' },
  { id: 'nodeArchive', path: '/statistics/node-archive', title: 'statisticsSections.nodeArchive' },
  { id: 'nodeStatus', path: '/statistics/node-status', title: 'statisticsSections.nodeStatus' },
  { id: 'devices', path: '/statistics/devices', title: 'statisticsSections.devices' },
] as const
export const archiveSettingsPath = '/settings/archive' as const
export const archiveSettingsTitle = 'statisticsSections.archiveSettings' as const

type StatisticsSection = typeof statisticsSections[number]['id']
type StatisticsAdmin = AdminDetails | null | undefined

export function canReadStatisticsSection(admin: StatisticsAdmin, section: StatisticsSection) {
  return isOwner(admin) || (section === 'nodeStatus' && hasPermission(admin, 'nodes', 'stats'))
}

export function visibleStatisticsSections(admin: StatisticsAdmin) {
  return statisticsSections.filter(section => canReadStatisticsSection(admin, section.id))
}

export function statisticsLandingPath(admin: StatisticsAdmin): string | null {
  return visibleStatisticsSections(admin)[0]?.path ?? null
}
