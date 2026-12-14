import PageHeader from '@/components/layout/page-header'
import { SettingsProvider } from '@/pages/_dashboard.settings'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { cn } from '@/lib/utils'
import { Fingerprint, FileText, ListFilter, Bell, Webhook, type LucideIcon } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink, Navigate, Outlet, useLocation } from 'react-router'

type AccessTab = {
  title: string
  path: string
  icon: LucideIcon
  editableSettings?: boolean
}

const accessTabs: AccessTab[] = [
  { title: 'subscriptionAccess.delivery', path: '/subscriptions/access', icon: ListFilter, editableSettings: true },
  { title: 'subscriptionAccess.responses', path: '/subscriptions/access/response-policies', icon: FileText },
  { title: 'subscriptionAccess.hwid', path: '/subscriptions/access/hwid', icon: Fingerprint, editableSettings: true },
  { title: 'subscriptionAccess.webhooks', path: '/subscriptions/access/webhooks', icon: Webhook },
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
  const isDelivery = location.pathname === '/subscriptions/access'
  const needsSettingsProvider = isDelivery ||
    location.pathname === '/subscriptions/access/hwid' ||
    location.pathname === '/subscriptions/access/notifications'
  const activeTab = location.pathname === '/subscriptions/access/hwid'
    ? 'hwid'
    : location.pathname === '/subscriptions/access/notifications'
      ? 'webhook'
      : 'subscriptions'

  if (!canRead) {
    return <p role="alert" className="p-4 text-sm text-muted-foreground">{t('subscriptionResponsePolicy.ui.noAccess')}</p>
  }

  if (isDelivery && !canEditSettings) {
    return <Navigate to="/subscriptions/access/response-policies" replace />
  }

  return (
    <div className="flex min-w-0 w-full flex-col">
      <PageHeader title="subscriptionAccess.title" description="subscriptionAccess.description" />
      <nav aria-label={t('subscriptionAccess.tabsLabel')} className="scrollbar-hide flex max-w-full gap-1 overflow-x-auto border-b px-4">
        {availableTabs.map(tab => (
          <NavLink
            key={tab.path}
            to={tab.path}
            ref={location.pathname === tab.path ? activeTabLinkRef : undefined}
            end
            className={({ isActive }) => cn(
              'flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm font-medium transition-colors',
              isActive ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            <tab.icon aria-hidden="true" className="size-4" />
            {t(tab.title)}
          </NavLink>
        ))}
      </nav>
      {needsSettingsProvider
        ? <SettingsProvider activeTab={activeTab}><Outlet /></SettingsProvider>
        : <Outlet />}
    </div>
  )
}
