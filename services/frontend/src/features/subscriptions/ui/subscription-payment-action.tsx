import { type Subscription } from '@/entities/subscription'
import { useTranslation } from 'react-i18next'

export function SubscriptionPaymentAction({ item }: { item: Pick<Subscription, 'entitlement'> }) {
  const { t } = useTranslation()
  if (item.entitlement !== 'payment_required') return null
  return <p className="text-sm text-muted-foreground">{t('subscriptionOperator.paymentUnavailable')}</p>
}
