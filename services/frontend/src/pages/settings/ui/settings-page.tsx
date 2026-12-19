import { Outlet, useLocation } from 'react-router'
import { useAdmin } from '@/entities/administrator'
import { SettingsContext } from '@/entities/settings'
import { useSettingsSession } from '@/features/update-settings'
import { settingsNavigation, settingsTabAccess, TabbedWorkspace } from '@/widgets/tabbed-workspace'

export default function SettingsPage() {
  const { pathname } = useLocation()
  const { admin } = useAdmin()
  const { canReadSettings, canReadGeneral } = settingsTabAccess(admin)
  const { tabs, activeTab, title } = settingsNavigation(pathname, canReadSettings, canReadGeneral)
  const session = useSettingsSession(activeTab, canReadSettings, canReadGeneral)
  return (
    <SettingsContext.Provider value={session}>
      <TabbedWorkspace title={title} description="manageSettings" tabs={tabs} activeId={activeTab}>
        <Outlet />
      </TabbedWorkspace>
    </SettingsContext.Provider>
  )
}
