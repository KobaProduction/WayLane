import type { Subscription } from '@/entities/subscription'
import { useTranslation } from 'react-i18next'

export function SubscriptionDeviceUsage({ item }: { item: Subscription }) {
  const { t } = useTranslation()
  if (!item.device_tracking) return t('accessEditor.disabled')
  const limit = item.effective_device_limit || '∞'
  return <span className="tabular-nums">{item.device_count == null ? limit : [item.device_count, limit].join(' / ')}</span>
}

export function inheritedDeviceLimit(item: Subscription, disabled: string) {
  const tracking = item.inherited_device_tracking ?? item.device_tracking
  if (!tracking) return disabled
  if (item.inherited_device_limit === undefined && item.device_limit != null) return null
  const limit = item.inherited_device_limit === undefined ? item.effective_device_limit : item.inherited_device_limit
  return limit || '∞'
}
