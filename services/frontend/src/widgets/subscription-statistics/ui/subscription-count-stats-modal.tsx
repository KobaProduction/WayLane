import { Activity } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { DistributionStatsDialog, type DistributionStatsData, type DistributionStatsSeries, type DistributionStatsProps } from './distribution-stats-dialog'

export type SubscriptionCountStatsModalData = DistributionStatsData
export type SubscriptionCountStatsModalSeries = DistributionStatsSeries

export default function SubscriptionCountStatsModal(props: DistributionStatsProps & { metricLabel: string }) {
  const { t } = useTranslation()
  return <DistributionStatsDialog {...props} Icon={Activity}
    title={t('statistics.userCountDetails', { defaultValue: 'User Count Details' })}
    totalLabel={t('statistics.totalUsers', { defaultValue: 'Total' })} />
}
