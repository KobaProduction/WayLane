import { SubscriptionDeviceAdmission } from '@/features/subscriptions/components/subscription-device-admission'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

export default function SubscriptionFirewallPage() {
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const canUpdate = hasPermission(admin, 'settings', 'update')
  if (!hasPermission(admin, 'settings', 'read')) {
    return <p role="alert" className="px-4 py-6 text-sm text-muted-foreground">{t('subscriptionDeviceEvents.ui.page.noAccess')}</p>
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <p className="text-sm text-muted-foreground">{t('subscriptionDevicesWorkspace.description')}</p>
        {canUpdate && <Link className="text-primary text-sm font-medium underline underline-offset-4" to="/subscriptions/access">{t('subscriptionDeviceEvents.ui.page.settingsLink')}</Link>}
      </div>
      <SubscriptionDeviceAdmission canUpdate={canUpdate} />
    </div>
  )
}
