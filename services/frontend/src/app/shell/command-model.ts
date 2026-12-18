import type { AdminDetails } from '@/shared/api/generated'
import { canReadResourcePage, hasPermission, isOwner } from '@/entities/administrator'
import { Cpu, FileUser, Group, LayoutDashboardIcon, ListTodo, Logs, PieChart, Server, Settings, Ticket, UserCog, type LucideIcon } from 'lucide-react'

export const createRoutes: Record<CommandCreateTarget, string> = {
  subscription: '/subscriptions',
  group: '/subscriptions/groups',
  host: '/subscriptions/hosts',
  node: '/nodes',
  admin: '/admins',
  template: '/templates/subscriptions',
  core: '/nodes/cores/new',
}

export function searchValue(...parts: Array<string | undefined>) {
  return parts
    .filter((part): part is string => Boolean(part))
    .map(part => part.replace(/[./]+/g, ' '))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export type CommandCreateTarget = 'subscription' | 'group' | 'host' | 'node' | 'admin' | 'template' | 'core'

export function commandNavigation(admin: AdminDetails | null | undefined) {
  const items: { title: string; url: string; icon: LucideIcon }[] = []
  if (hasPermission(admin, 'system', 'read')) items.push({ title: 'dashboard', url: '/', icon: LayoutDashboardIcon })
  if (hasPermission(admin, 'subscriptions', 'read')) items.push({ title: 'subscriptions', url: '/subscriptions', icon: Ticket })
  if (isOwner(admin)) items.push({ title: 'statistics', url: '/statistics', icon: PieChart })
  if (hasPermission(admin, 'settings', 'read')) items.push({ title: 'subscriptionAccess.title', url: '/subscriptions/access', icon: ListTodo })
  if (canReadResourcePage(admin, 'hosts')) items.push({ title: 'hosts', url: '/subscriptions/hosts', icon: ListTodo })
  if (canReadResourcePage(admin, 'groups')) items.push({ title: 'groups', url: '/subscriptions/groups', icon: Group })
  if (canReadResourcePage(admin, 'admins')) items.push({ title: 'admins.title', url: '/admins', icon: UserCog })
  if (canReadResourcePage(admin, 'nodes')) items.push({ title: 'navigationUX.autonomousNodes', url: '/nodes', icon: Server })
  if (hasPermission(admin, 'nodes', 'logs')) items.push({ title: 'navigationUX.telemetry', url: '/nodes/logs', icon: Logs })
  if (canReadResourcePage(admin, 'cores')) items.push({ title: 'settings.cores.title', url: '/nodes/cores', icon: Cpu })
  if (canReadResourcePage(admin, 'templates')) items.push({ title: 'templates.subscriptionTemplates', url: '/templates/subscriptions', icon: FileUser })
  if (isOwner(admin) || hasPermission(admin, 'system', 'update')) items.push({ title: 'settings.title', url: '/settings', icon: Settings })
  return items
}

export function commandCreation(admin: AdminDetails | null | undefined) {
  const items: { target: CommandCreateTarget; title: string; icon: LucideIcon }[] = []
  if (hasPermission(admin, 'subscriptions', 'create')) items.push({ target: 'subscription', title: 'createSubscription', icon: Ticket })
  if (hasPermission(admin, 'groups', 'create')) items.push({ target: 'group', title: 'createGroup', icon: Group })
  if (hasPermission(admin, 'hosts', 'create')) items.push({ target: 'host', title: 'hostsDialog.addHost', icon: ListTodo })
  if (hasPermission(admin, 'nodes', 'create')) items.push({ target: 'node', title: 'nodes.addNode', icon: Server })
  if (hasPermission(admin, 'admins', 'create')) items.push({ target: 'admin', title: 'admins.createAdmin', icon: UserCog })
  if (hasPermission(admin, 'templates', 'create')) items.push({ target: 'template', title: 'templates.addTemplate', icon: FileUser })
  if (hasPermission(admin, 'cores', 'create')) items.push({ target: 'core', title: 'nodes.infrastructure.createConfiguration', icon: Cpu })
  return items
}
