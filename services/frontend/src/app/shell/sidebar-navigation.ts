import type { AdminDetails } from '@/shared/api/generated'
import { canReadResourcePage, hasPermission, isOwner } from '@/entities/administrator'
import { DISCUSSION_GROUP, DOCUMENTATION, REPO_URL } from '@/shared/config/Project'
import {
  Activity, BookOpen, Boxes, Cpu, Database, FileCode2, FileUser, GitFork, Group, Key,
  LayoutDashboardIcon, LayoutTemplate, ListTodo, Lock, Logs, KeyRound, Network, Palette,
  PieChart, RssIcon, Settings, Settings2, Server, ShieldCheck, Ticket, UserCog, UserKey,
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
      { title: 'navigationUX.autonomousNodes', url: '/nodes', icon: Server, matchPaths: ['/nodes/registry'] }),
    ...visible(canReadResourcePage(admin, 'cores'),
      { title: 'nodes.infrastructure.configurations', url: '/nodes/cores', icon: Cpu, matchPrefix: true },
      { title: 'nodes.presets.blocks.catalogName', url: '/nodes/presets', icon: FileCode2 },
      { title: 'nodes.infrastructure.networks', url: '/nodes/wireguard', icon: Network },
      { title: 'nodes.tlsNav', url: '/tls-presets', icon: Lock }),
    ...visible(canReadResourcePage(admin, 'nodes'),
      { title: 'nodes.infrastructure.invitations', url: '/nodes/tokens', icon: KeyRound },
      { title: 'nodes.infrastructure.registries', url: '/nodes/registries', icon: Database }),
    ...visible(hasPermission(admin, 'nodes', 'logs'), { title: 'navigationUX.telemetry', url: '/nodes/logs', icon: Logs }),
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
      { title: 'subscriptionAccess.list', url: '/subscriptions', icon: Ticket }),
    ...visible(hasPermission(admin, 'settings', 'read'),
      { title: 'subscriptionAccess.title', url: '/subscriptions/access', icon: ShieldCheck, matchPrefix: true }),
    ...visible(canReadResourcePage(admin, 'groups'), { title: 'groups', url: '/subscriptions/groups', icon: Group }),
    ...visible(canReadResourcePage(admin, 'hosts'), { title: 'hosts', url: '/subscriptions/hosts', icon: ListTodo }),
  ]
}

function settingsItems(admin: SidebarAdmin): NavItem[] {
  const mayUpdateSettings = hasPermission(admin, 'settings', 'update')
  return [
    ...visible(mayUpdateSettings && hasPermission(admin, 'settings', 'read_general'),
      { title: 'settings.general.title', url: '/settings/general', icon: Settings }),
    ...visible(mayUpdateSettings && hasPermission(admin, 'settings', 'read'),
      { title: 'settings.trafficAccounting.title', url: '/settings/traffic-accounting', icon: Activity },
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
    ...group('subscriptions', Ticket, subscriptionItems(admin)),
    ...visible(isOwner(admin) || hasPermission(admin, 'nodes', 'stats'), { title: 'statistics', url: '/statistics', icon: PieChart }),
    ...visible(canReadResourcePage(admin, 'admins'), { title: 'admins.title', url: '/admins', icon: UserCog }),
    ...visible(isOwner(admin), { title: 'adminRoles.title', url: '/admin-roles', icon: UserKey }),
    ...visible(canReadResourcePage(admin, 'api_keys'), { title: 'apiKeys.title', url: '/api-keys', icon: Key }),
    ...group('nodes.infrastructure.title', Boxes, infrastructureItems(admin)),
    ...group('templates.title', LayoutTemplate, templateItems(admin)),
    ...group('settings.title', Settings2, settingsItems(admin), '/settings'),
  ]
}

export function sidebarNavigation(admin: SidebarAdmin) {
  const canReadSystem = hasPermission(admin, 'system', 'read')
  return { canReadSystem, navMain: mainItems(admin, canReadSystem), navSecondary: [], community }
}
