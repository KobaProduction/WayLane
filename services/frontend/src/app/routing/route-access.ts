import type { AdminDetails } from '@/shared/api/generated'
import { canReadResourcePage, hasPermission, isOwner } from '@/entities/administrator'
import { archiveSettingsPath, canReadStatisticsSection, statisticsSections } from './statistics-paths'
import { canonicalCoreConfigurationPath, coreConfigurationsRoot } from './core-configuration-path'

type Permission = (admin: AdminDetails) => boolean
type MatchRoute = (pathname: string) => boolean
type RouteRule = readonly [MatchRoute, Permission]

const exact = (path: string): MatchRoute => value => value === path
const prefix = (prefix: string): MatchRoute => value => value.startsWith(prefix)
const permit = (resource: string, action: string): Permission => admin => hasPermission(admin, resource, action)
const read = (resource: string): Permission => admin => canReadResourcePage(admin, resource)
const either = (...permissions: Permission[]): Permission => admin => permissions.some(permission => permission(admin))
const both = (...permissions: Permission[]): Permission => admin => permissions.every(permission => permission(admin))
const allow = () => true
const deny = () => false
const canReadStatistics = either(isOwner, permit('nodes', 'stats'))

const landingRoutes: ReadonlyArray<readonly [string, Permission]> = [
  ['/', permit('system', 'read')],
  ['/subscriptions', permit('subscriptions', 'read')],
  ['/subscriptions/access/response-policies', permit('settings', 'read')],
  ['/statistics', isOwner],
  ['/subscriptions/hosts', read('hosts')],
  ['/subscriptions/groups', read('groups')],
  ['/admins', read('admins')],
  ['/nodes', read('nodes')],
  [coreConfigurationsRoot, read('cores')],
  ['/nodes/logs', permit('nodes', 'logs')],
  ['/statistics', permit('nodes', 'stats')],
  ['/templates/subscriptions', read('templates')],
  ['/templates/client', read('client_templates')],
]

const templateRules: readonly RouteRule[] = [
  [exact('/templates'), either(read('templates'), read('client_templates'))],
  [prefix('/templates/client'), read('client_templates')],
  [prefix('/templates/subscriptions'), read('templates')],
  [prefix('/templates'), deny],
]

const nodeRules: readonly RouteRule[] = [
  [exact(coreConfigurationsRoot), read('cores')],
  [exact(coreConfigurationsRoot + '/new'), permit('cores', 'create')],
  [exact(coreConfigurationsRoot + '/approvals'), isOwner],
  [prefix(coreConfigurationsRoot + '/'), permit('cores', 'update')],
  [exact('/nodes/presets'), read('cores')],
  [prefix('/nodes/logs'), permit('nodes', 'logs')],
  [prefix('/nodes/tokens'), permit('nodes', 'read')],
  [exact('/nodes/registries'), permit('nodes', 'read')],
  [prefix('/nodes'), read('nodes')],
]

const routeRules: readonly RouteRule[] = [
  [exact('/'), permit('system', 'read')],
  [prefix('/theme'), allow],
  [prefix('/settings/theme'), allow],
  [exact('/subscriptions/access/hwid'), both(permit('settings', 'read'), permit('settings', 'update'))],
  [exact('/subscriptions/access/notifications'), both(permit('settings', 'read'), permit('settings', 'update'))],
  [exact('/subscriptions/access'), permit('settings', 'read')],
  [prefix('/subscriptions/access/'), permit('settings', 'read')],
  [exact('/subscriptions/hosts'), read('hosts')],
  [exact('/subscriptions/hosts/balancers'), read('hosts')],
  [exact('/subscriptions/groups'), read('groups')],
  [prefix('/subscriptions'), permit('subscriptions', 'read')],
  [exact('/statistics'), canReadStatistics],
  [exact('/statistics/'), canReadStatistics],
  ...statisticsSections.map(({ id, path }): RouteRule => [exact(path), admin => canReadStatisticsSection(admin, id)]),
  [prefix('/statistics/'), deny],
  [prefix('/tls-presets'), permit('cores', 'read')],
  ...templateRules,
  [prefix('/admin-roles'), isOwner],
  [prefix('/admins'), read('admins')],
  [prefix('/api-keys'), read('api_keys')],
  ...nodeRules,
  [exact(archiveSettingsPath), isOwner],
  [prefix('/settings/general'), both(permit('settings', 'read_general'), permit('settings', 'update'))],
  [exact('/settings'), allow],
  [prefix('/settings'), both(permit('settings', 'read'), permit('settings', 'update'))],
  [prefix('/bulk'), deny],
]

export function firstAllowedRoute(admin: AdminDetails | null | undefined) {
  if (!admin) return '/login'
  return landingRoutes.find(([, permission]) => permission(admin))?.[0] ?? '/settings/theme'
}

export function canAccessRoute(admin: AdminDetails | null | undefined, pathname: string) {
  if (!admin) return false
  const canonical = canonicalCoreConfigurationPath(pathname.replace(/\/+$/, '') || '/')
  return routeRules.find(([matches]) => matches(canonical))?.[1](admin) ?? true
}
