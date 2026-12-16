import PageHeader from '@/components/layout/page-header'
import SubscriptionSettings from './_dashboard.settings.subscriptions'
import { SettingsProvider } from '@/pages/_dashboard.settings'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { cn } from '@/lib/utils'
import { Monitor, FlaskConical, Globe, Fingerprint, FileText, ListFilter, Bell, Webhook, type LucideIcon } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink, Outlet, useLocation } from 'react-router'

type AccessTab = {
  title: string
  path: string
  icon: LucideIcon
  editableSettings?: boolean
}

const accessTabs: AccessTab[] = [
  { title: 'accessEditor.general', path: '/subscriptions/access', icon: ListFilter },
  { title: 'accessEditor.clients', path: '/subscriptions/access/clients', icon: Monitor },
  { title: 'accessEditor.presets', path: '/subscriptions/access/response-policies', icon: FileText },
  { title: 'subscriptionAccess.hwid', path: '/subscriptions/access/hwid', icon: Fingerprint },
  { title: 'accessEditor.browser', path: '/subscriptions/access/browser', icon: Globe },
  { title: 'accessEditor.integrations', path: '/subscriptions/access/webhooks', icon: Webhook },
  { title: 'accessEditor.simulator', path: '/subscriptions/access/simulator', icon: FlaskConical },
  { title: 'subscriptionAccess.notifications', path: '/subscriptions/access/notifications', icon: Bell, editableSettings: true },
]

export default function SubscriptionsAccess() {
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const location = useLocation()
  const activeTabLinkRef = useRef<HTMLAnchorElement | null>(null)

  useEffect(() => {
    activeTabLinkRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [location.pathname])

  const canRead = hasPermission(admin, 'settings', 'read')
  const canEditSettings = canRead && hasPermission(admin, 'settings', 'update')
  const availableTabs = accessTabs.filter(tab => !tab.editableSettings || canEditSettings)
  const section = location.pathname.split('/')[3] || 'general'
  if (!canRead) {
    return (
      <p role="alert" className="text-muted-foreground p-4 text-sm">
        {t('subscriptionResponsePolicy.ui.noAccess')}
      </p>
    )
  }

  return (
    <div className="flex w-full min-w-0 flex-col">
      <PageHeader title="subscriptionAccess.title" description="subscriptionAccess.description" />
      <nav aria-label={t('subscriptionAccess.tabsLabel')} className="scrollbar-hide flex max-w-full gap-1 overflow-x-auto border-b px-4">
        {availableTabs.map(tab => (
          <NavLink
            key={tab.path}
            to={tab.path}
            ref={location.pathname === tab.path ? activeTabLinkRef : undefined}
            end
            className={({ isActive }) =>
              cn(
                'flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm font-medium transition-colors',
                isActive ? 'border-primary text-foreground' : 'text-muted-foreground hover:text-foreground border-transparent',
              )
            }
          >
            <tab.icon aria-hidden="true" className="size-4" />
            {t(tab.title)}
          </NavLink>
        ))}
      </nav>
      <div hidden={section === 'notifications'}>
        <SubscriptionSettings section={section} canEdit={canEditSettings} />
      </div>
      {section === 'notifications' && (
        <SettingsProvider activeTab="webhook">
          <Outlet />
        </SettingsProvider>
      )}
    </div>
  )
}
