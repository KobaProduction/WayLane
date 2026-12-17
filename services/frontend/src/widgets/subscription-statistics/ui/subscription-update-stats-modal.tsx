import { Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { DistributionStatsDialog, type DistributionStatsData, type DistributionStatsSeries, type DistributionStatsProps } from './distribution-stats-dialog'

export type SubscriptionUpdateStatsModalData = DistributionStatsData
export type SubscriptionUpdateStatsModalSeries = DistributionStatsSeries

export default function SubscriptionUpdateStatsModal(props: DistributionStatsProps) {
  const { t } = useTranslation()
  return <DistributionStatsDialog {...props} Icon={Users}
    title={t('statistics.subscriptionDistributionDetails', { defaultValue: 'Subscription Client Details' })}
    metricLabel={t('statistics.subscriptionDistribution', { defaultValue: 'Subscription Client Distribution' })}
    totalLabel={t('statistics.subscriptions', { defaultValue: 'Subscriptions' })} />
}
