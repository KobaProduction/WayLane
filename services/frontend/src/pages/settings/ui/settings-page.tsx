import PageHeader from '@/shared/ui/page-header'
import { SettingsContext } from '@/entities/settings'
import { useSettingsSession } from '@/features/update-settings'
import { useAdmin } from '@/entities/administrator'
import { cn } from '@/shared/lib/utils'
import { hasPermission } from '@/entities/administrator'
import { useTranslation } from 'react-i18next'
import { Outlet, useLocation, useNavigate } from 'react-router'
import { settingsNavigation } from '../model/settings-navigation'

export default function SettingsPage() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const canUpdate = hasPermission(admin, 'settings', 'update')
  const canReadSettings = canUpdate && hasPermission(admin, 'settings', 'read')
  const canReadGeneral = canUpdate && hasPermission(admin, 'settings', 'read_general')
  const { tabs, activeTab } = settingsNavigation(pathname, canReadSettings, canReadGeneral)
  const settingsContextValue = useSettingsSession(activeTab, canReadSettings, canReadGeneral)

  return (
    <SettingsContext.Provider value={settingsContextValue}>
      <div className="flex w-full flex-col items-start gap-0">
        <PageHeader title={t(`settings.${activeTab}.title`)} description="manageSettings" />

        <div className="relative w-full">
          <div className="flex">
            <div className="w-full">
              <div className="scrollbar-hide flex overflow-x-auto border-b px-4 lg:flex-wrap">
                {tabs.map(tab => {
                  const isActive = activeTab === tab.id
                  return (
                    <button
                      key={tab.id}
                      onClick={() => navigate(tab.url)}
                      className={cn(
                        'relative flex-shrink-0 px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors',
                        isActive ? 'border-primary text-foreground border-b-2' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <tab.icon className="h-4 w-4" />
                        <span>{t(tab.label)}</span>
                      </div>
                    </button>
                  )
                })}
              </div>
              <div>
                <Outlet />
              </div>
            </div>
          </div>
        </div>
      </div>
    </SettingsContext.Provider>
  )
}
