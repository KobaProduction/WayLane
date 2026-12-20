import { Outlet, useLocation } from 'react-router'
import { useAdmin } from '@/entities/administrator'
import { SettingsContext } from '@/entities/settings'
import { useSettingsSession, type SettingsSection } from '@/features/update-settings'
import { settingsNavigation, settingsTabAccess, TabbedWorkspace } from '@/widgets/tabbed-workspace'

function SettingsForm({ section, access }: { section: SettingsSection; access: ReturnType<typeof settingsTabAccess> }) {
  const session = useSettingsSession(section, access.canReadSettings, access.canReadGeneral)
  return <SettingsContext.Provider value={session}><Outlet /></SettingsContext.Provider>
}

export default function SettingsPage() {
  const { pathname } = useLocation()
  const { admin } = useAdmin()
  const access = settingsTabAccess(admin)
  const { tabs, activeTab, title } = settingsNavigation(pathname, access.canReadSettings, access.canReadGeneral, access.canManageTls)
  return (
    <TabbedWorkspace title={title} description={activeTab === 'tls' ? undefined : 'manageSettings'} tabs={tabs} activeId={activeTab}>
      {activeTab === 'tls' ? <Outlet /> : <SettingsForm section={activeTab} access={access} />}
    </TabbedWorkspace>
  )
}
