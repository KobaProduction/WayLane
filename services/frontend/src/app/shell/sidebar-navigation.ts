import { archiveSettingsPath, archiveSettingsTitle, visibleStatisticsSections } from '../routing/statistics-paths'
import type { NavigationItem } from './navigation-state'
import type { AdminDetails } from '@/shared/api/generated'
import { canManageResource, canReadNodeConnections, canReadResourcePage, hasPermission, isOwner } from '@/entities/administrator'
import { DISCUSSION_GROUP, DOCUMENTATION, REPO_URL } from '@/shared/config/Project'
import {
  Activity, Archive, BookOpen, Boxes, Cpu, Database, GitFork, Group, Key,
  LayoutDashboardIcon, ListTodo, Lock, KeyRound, Palette,
  PieChart, RssIcon, Smartphone, Settings, Settings2, Server, ShieldCheck, Ticket, UserCog, UserKey,
} from 'lucide-react'

type SupportLink = Pick<NavigationItem, 'title' | 'url' | 'icon'> & { target: '_blank' }

const visible = (allowed: boolean, ...items: NavigationItem[]) => allowed ? items : []
const group = (title: string, icon: NavigationItem['icon'], children: NavigationItem[], href?: string) =>
  children.length ? [{ title, icon, url: href ?? children[0].url, items: children }] : []

type SidebarAdmin = AdminDetails | null | undefined

function infrastructureItems(admin: SidebarAdmin): NavigationItem[] {
  const canReadNodes = canReadResourcePage(admin, 'nodes')
  const canReadLogs = hasPermission(admin, 'nodes', 'logs')
  return [
    ...visible(canReadNodes || canReadLogs, {
      title: 'nodes.directoryTitle', icon: Server, url: canReadNodes ? '/nodes' : '/nodes/logs',
      matchPaths: canReadNodes ? [
        '/nodes/registry', ...(canReadLogs ? ['/nodes/logs'] : []), ...(canReadNodeConnections(admin) ? ['/nodes/connections'] : []),
      ] : [],
    }),
    ...visible(canReadResourcePage(admin, 'cores'),
      { title: 'coreConfigurations.title', url: '/core-configurations', icon: Cpu, matchPrefix: true,
        matchPaths: ['/nodes/presets', '/tls-presets'] }),
    ...visible(canReadNodes,
      { title: 'nodes.infrastructure.invitations', url: '/nodes/tokens', icon: KeyRound },
      { title: 'nodes.infrastructure.registries', url: '/nodes/registries', icon: Database }),
  ]
}

function subscriptionItems(admin: SidebarAdmin): NavigationItem[] {
  return [
    ...visible(hasPermission(admin, 'subscriptions', 'read'),
      { title: 'subscriptionAccess.list', url: '/subscriptions', icon: Ticket }),
    ...visible(hasPermission(admin, 'settings', 'read'),
      { title: 'subscriptionAccess.title', url: '/subscriptions/access', icon: ShieldCheck, matchPrefix: true }),
    ...visible(canReadResourcePage(admin, 'groups'), { title: 'groups', url: '/subscriptions/groups', icon: Group }),
    ...visible(canReadResourcePage(admin, 'hosts'), { title: 'hosts', url: '/subscriptions/hosts', icon: ListTodo, matchPaths: ['/subscriptions/hosts/balancers'] }),
  ]
}

function settingsItems(admin: SidebarAdmin): NavigationItem[] {
  const mayUpdateSettings = hasPermission(admin, 'settings', 'update')
  return [
    ...visible(mayUpdateSettings && hasPermission(admin, 'settings', 'read_general'),
      { title: 'settings.general.title', url: '/settings/general', icon: Settings }),
    ...visible(mayUpdateSettings && hasPermission(admin, 'settings', 'read'),
      { title: 'settings.trafficAccounting.title', url: '/settings/traffic-accounting', icon: Activity },
      { title: 'settings.cleanup.title', url: '/settings/cleanup', icon: Database }),
    ...visible(canManageResource(admin, 'cores', ['update']), { title: 'nodes.tlsNav', url: '/settings/tls', icon: Lock }),
    ...visible(isOwner(admin), { title: archiveSettingsTitle, url: archiveSettingsPath, icon: Archive }),
    { title: 'theme.title', url: '/settings/theme', icon: Palette },
  ]
}

const projectSource: SupportLink = { title: 'navigationUX.projectSource', url: REPO_URL, icon: GitFork, target: '_blank' }
const community: SupportLink[] = [
  { title: 'documentation', url: DOCUMENTATION, icon: BookOpen, target: '_blank' },
  { title: 'discussionGroup', url: DISCUSSION_GROUP, icon: RssIcon, target: '_blank' },
]

const statisticsIcons = { subscriptionTraffic: Activity, subscriptionArchive: Archive, nodeArchive: Database, nodeStatus: Server, devices: Smartphone }

function statisticsItems(admin: SidebarAdmin): NavigationItem[] {
  return visibleStatisticsSections(admin).map(section => ({
    title: section.title, url: section.path, icon: statisticsIcons[section.id],
  }))
}

function mainItems(admin: SidebarAdmin, canReadSystem: boolean): NavigationItem[] {
  return [
    ...visible(canReadSystem, { title: 'dashboard', url: '/', icon: LayoutDashboardIcon }),
    ...group('subscriptions', Ticket, subscriptionItems(admin)),
    ...group('statistics', PieChart, statisticsItems(admin), '/statistics'),
    ...visible(canReadResourcePage(admin, 'admins'), { title: 'admins.title', url: '/admins', icon: UserCog }),
    ...visible(isOwner(admin), { title: 'adminRoles.title', url: '/admin-roles', icon: UserKey }),
    ...visible(canReadResourcePage(admin, 'api_keys'), { title: 'apiKeys.title', url: '/api-keys', icon: Key }),
    ...group('nodes.infrastructure.title', Boxes, infrastructureItems(admin)),
    ...group('settings.title', Settings2, settingsItems(admin), '/settings'),
  ]
}

export function sidebarNavigation(admin: SidebarAdmin) {
  const canReadSystem = hasPermission(admin, 'system', 'read')
  const owner = isOwner(admin)
  const support = owner ? [...community, projectSource] : [projectSource]
  return { canReadSystem, navMain: mainItems(admin, canReadSystem), support,
    supportTitle: owner ? 'community' : 'navigationUX.projectResources' }
}
