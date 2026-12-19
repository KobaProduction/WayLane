import { navigationDestinations } from './navigation-state'
import { sidebarNavigation } from './sidebar-navigation'
import type { AdminDetails } from '@/shared/api/generated'
import { hasPermission } from '@/entities/administrator'
import { Cpu, FileUser, Group, ListTodo, Server, Ticket, UserCog, type LucideIcon } from 'lucide-react'

export const createRoutes: Record<CommandCreateTarget, string> = {
  subscription: '/subscriptions',
  group: '/subscriptions/groups',
  host: '/subscriptions/hosts',
  node: '/nodes',
  admin: '/admins',
  template: '/templates/subscriptions',
  core: '/core-configurations/new',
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
  if (!admin) return []
  const { navMain } = sidebarNavigation(admin)
  // Theme settings already has its own keyboard-action group.
  return navigationDestinations(navMain).filter(item => item.url !== '/settings/theme')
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
