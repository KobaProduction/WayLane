import { useTranslation } from 'react-i18next'
import { Badge } from '@/shared/ui/badge'
import { statusColors } from '@/shared/lib/status-colors'
import { subscriptionState, type Subscription } from '../model/subscription'

export function SubscriptionStatusBadge({ item }: { item: Subscription }) {
  const { t } = useTranslation()
  const { label, status } = subscriptionState(item)
  return <Badge variant="secondary" className={`gap-1.5 px-2 py-1 ${statusColors[status]?.statusColor ?? ''}`}>
    <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />{t(label)}
  </Badge>
}
