import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { SubscriptionSettingsForm } from '@/features/subscriptions'

export default function SubscriptionSettings() {
  const { t } = useTranslation()
  const navigation = (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
      <p className="text-sm text-muted-foreground">Сценарии ошибок подписок и события устройств настраиваются отдельно.</p>
      <Link className="text-primary text-sm font-medium underline underline-offset-4" to="/subscriptions/devices">{t('subscriptionDevicesWorkspace.title')}</Link>
    </div>
  )
  return <SubscriptionSettingsForm navigation={navigation} />
}
