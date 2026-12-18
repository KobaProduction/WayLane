import { useTranslation } from 'react-i18next'
import type { ProductSubscription } from '../model/product-subscriptions'

export function SubscriptionPaymentAction({ item }: { item: Pick<ProductSubscription, 'entitlement'> }) {
  const { t } = useTranslation()
  if (item.entitlement !== 'payment_required') return null
  return <p className="text-sm text-muted-foreground">{t('subscriptionOperator.paymentUnavailable')}</p>
}
