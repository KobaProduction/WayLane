import { Activity, Database, Palette, Settings as SettingsIcon } from 'lucide-react'
import type { SettingsSection } from '@/features/update-settings'
import type { LucideIcon } from 'lucide-react'

interface Tab {
  id: SettingsSection
  label: string
  icon: LucideIcon
  url: string
}

const allTabs: Tab[] = [
  { id: 'general', label: 'settings.general.title', icon: SettingsIcon, url: '/settings/general' },
  { id: 'trafficAccounting', label: 'settings.trafficAccounting.title', icon: Activity, url: '/settings/traffic-accounting' },
  { id: 'cleanup', label: 'settings.cleanup.title', icon: Database, url: '/settings/cleanup' },
  { id: 'theme', label: 'theme.title', icon: Palette, url: '/settings/theme' },
]

export function settingsNavigation(pathname: string, canReadSettings: boolean, canReadGeneral: boolean) {
  const tabs = allTabs.filter(tab => {
    if (tab.id === 'theme') return true
    if (tab.id === 'general') return canReadGeneral
    return canReadSettings
  })
  const route = pathname.replace(/\/+$/, '')
  const current = tabs.find(tab => tab.url === route)
  const activeTab: SettingsSection = current?.id ?? (canReadGeneral ? 'general' : 'theme')
  return { tabs, activeTab }
}
