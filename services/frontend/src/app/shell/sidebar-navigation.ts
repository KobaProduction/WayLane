import type { AdminDetails } from '@/shared/api/generated'
import { canReadResourcePage, hasPermission, isOwner } from '@/entities/administrator'
import { DISCUSSION_GROUP, DOCUMENTATION, REPO_URL } from '@/shared/config/Project'
import {
  Activity, BookOpen, Cpu, Database, FileCode2, FileUser, Fingerprint, GitFork, Group, Key,
  LayoutDashboardIcon, LayoutTemplate, ListTodo, Lock, Logs, KeyRound, Network, Palette,
  PieChart, RssIcon, Settings, Settings2, Share2Icon, UserCog, UserKey, UsersIcon, Webhook,
  type LucideIcon,
} from 'lucide-react'

interface NavItem {
  title: string
  url: string
  icon: LucideIcon
  matchPaths?: string[]
  matchPrefix?: boolean
  target?: string
  items?: NavItem[]
}

const visible = (allowed: boolean, ...items: NavItem[]) => allowed ? items : []
const group = (title: string, icon: LucideIcon, children: NavItem[], href?: string) =>
  children.length ? [{ title, icon, url: href ?? children[0].url, items: children }] : []

type SidebarAdmin = AdminDetails | null | undefined

function infrastructureItems(admin: SidebarAdmin): NavItem[] {
  return [
    ...visible(canReadResourcePage(admin, 'nodes'),
      { title: 'nodes.serversNav', url: '/nodes', icon: Share2Icon, matchPaths: ['/nodes/registry'] }),
    ...visible(canReadResourcePage(admin, 'cores'),
      { title: 'nodes.infrastructure.configurations', url: '/nodes/cores', icon: Cpu, matchPrefix: true },
      { title: 'nodes.presets.title', url: '/nodes/presets', icon: FileCode2 },
      { title: 'nodes.infrastructure.networks', url: '/nodes/wireguard', icon: Network },
      { title: 'nodes.tlsNav', url: '/tls-presets', icon: Lock }),
    ...visible(canReadResourcePage(admin, 'nodes'),
      { title: 'nodes.infrastructure.invitations', url: '/nodes/tokens', icon: KeyRound },
      { title: 'nodes.infrastructure.registries', url: '/nodes/registries', icon: Database }),
    ...visible(hasPermission(admin, 'nodes', 'logs'), { title: 'nodes.logs.title', url: '/nodes/logs', icon: Logs }),
  ]
}

function templateItems(admin: SidebarAdmin): NavItem[] {
  return [
    ...visible(canReadResourcePage(admin, 'templates'),
      { title: 'templates.subscriptionTemplates', url: '/templates/subscriptions', icon: FileUser }),
    ...visible(canReadResourcePage(admin, 'client_templates'),
      { title: 'templates.clientTemplates', url: '/templates/client', icon: FileCode2 }),
  ]
}

function subscriptionItems(admin: SidebarAdmin): NavItem[] {
  return [
    ...visible(hasPermission(admin, 'subscriptions', 'read'),
      { title: 'subscriptions', url: '/subscriptions', icon: UsersIcon }),
    ...visible(hasPermission(admin, 'settings', 'read'),
      { title: 'subscriptionResponsePolicy.title', url: '/subscriptions/response-policies', icon: RssIcon },
      { title: 'subscriptionDevicesWorkspace.title', url: '/subscriptions/devices', icon: RssIcon }),
  ]
}

function settingsItems(admin: SidebarAdmin): NavItem[] {
  const mayUpdateSettings = hasPermission(admin, 'settings', 'update')
  return [
    ...visible(mayUpdateSettings && hasPermission(admin, 'settings', 'read_general'),
      { title: 'settings.general.title', url: '/settings/general', icon: Settings }),
    ...visible(mayUpdateSettings && hasPermission(admin, 'settings', 'read'),
      { title: 'settings.trafficAccounting.title', url: '/settings/traffic-accounting', icon: Activity },
      { title: 'settings.subscriptions.title', url: '/settings/subscriptions', icon: ListTodo },
      { title: 'settings.hwid.title', url: '/settings/hwid', icon: Fingerprint },
      { title: 'settings.webhook.title', url: '/settings/webhook', icon: Webhook },
      { title: 'settings.cleanup.title', url: '/settings/cleanup', icon: Database }),
    { title: 'theme.title', url: '/settings/theme', icon: Palette },
  ]
}

const community: NavItem[] = [
  { title: 'documentation', url: DOCUMENTATION, icon: BookOpen, target: '_blank' },
  { title: 'discussionGroup', url: DISCUSSION_GROUP, icon: RssIcon, target: '_blank' },
  { title: 'WayLane GitHub', url: REPO_URL, icon: GitFork, target: '_blank' },
]

function mainItems(admin: SidebarAdmin, canReadSystem: boolean): NavItem[] {
  return [
    ...visible(canReadSystem, { title: 'dashboard', url: '/', icon: LayoutDashboardIcon }),
    ...group('subscriptions', UsersIcon, subscriptionItems(admin)),
    ...visible(hasPermission(admin, 'nodes', 'stats'), { title: 'statistics', url: '/statistics', icon: PieChart }),
    ...visible(canReadResourcePage(admin, 'hosts'), { title: 'hosts', url: '/hosts', icon: ListTodo }),
    ...visible(canReadResourcePage(admin, 'groups'), { title: 'groups', url: '/groups', icon: Group }),
    ...visible(canReadResourcePage(admin, 'admins'), { title: 'admins.title', url: '/admins', icon: UserCog }),
    ...visible(isOwner(admin), { title: 'adminRoles.title', url: '/admin-roles', icon: UserKey }),
    ...visible(canReadResourcePage(admin, 'api_keys'), { title: 'apiKeys.title', url: '/api-keys', icon: Key }),
    ...group('nodes.infrastructure.title', Share2Icon, infrastructureItems(admin)),
    ...group('templates.title', LayoutTemplate, templateItems(admin)),
    ...group('settings.title', Settings2, settingsItems(admin), '/settings'),
  ]
}

export function sidebarNavigation(admin: SidebarAdmin) {
  const canReadSystem = hasPermission(admin, 'system', 'read')
  return { canReadSystem, navMain: mainItems(admin, canReadSystem), navSecondary: [], community }
}
