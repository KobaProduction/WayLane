import { Activity, Database, Lock, Palette, Settings as SettingsIcon } from 'lucide-react'
import { canManageResource, hasPermission } from '@/entities/administrator'
import type { AdminDetails } from '@/shared/api/generated'
import type { SettingsSection } from '@/features/update-settings'
import type { LucideIcon } from 'lucide-react'

interface Tab {
  id: SettingsSection | 'tls'
  label: string
  icon: LucideIcon
  url: string
}

const allTabs: Tab[] = [
  { id: 'general', label: 'settings.general.title', icon: SettingsIcon, url: '/settings/general' },
  { id: 'trafficAccounting', label: 'settings.trafficAccounting.title', icon: Activity, url: '/settings/traffic-accounting' },
  { id: 'cleanup', label: 'settings.cleanup.title', icon: Database, url: '/settings/cleanup' },
  { id: 'tls', label: 'nodes.tlsNav', icon: Lock, url: '/settings/tls' },
  { id: 'theme', label: 'theme.title', icon: Palette, url: '/settings/theme' },
]

export function settingsNavigation(pathname: string, canReadSettings: boolean, canReadGeneral: boolean, canManageTls = false) {
  const tabs = allTabs.filter(tab => {
    if (tab.id === 'theme') return true
    if (tab.id === 'tls') return canManageTls
    if (tab.id === 'general') return canReadGeneral
    return canReadSettings
  })
  const route = pathname.replace(/\/+$/, '')
  const current = tabs.find(tab => tab.url === route)
  const activeTab = current?.id ?? (canReadGeneral ? 'general' : 'theme')
  const title = allTabs.find(tab => tab.id === activeTab)?.label ?? 'theme.title'
  return { tabs, activeTab, title }
}

export function settingsTabAccess(admin: AdminDetails | null | undefined) {
  const mayUpdate = hasPermission(admin, 'settings', 'update')
  return { canManageTls: canManageResource(admin, 'cores', ['update']),
    canReadSettings: mayUpdate && hasPermission(admin, 'settings', 'read'),
    canReadGeneral: mayUpdate && hasPermission(admin, 'settings', 'read_general') }
}
