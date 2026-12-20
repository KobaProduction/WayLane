import { Progress } from '@/shared/ui/progress'
import { type Subscription } from '@/entities/subscription'
import { useTranslation } from 'react-i18next'

const units = ['bytes', 'kibibytes', 'mebibytes', 'gibibytes', 'tebibytes', 'pebibytes']

function trafficAmount(bytes: number, format: Intl.NumberFormat, t: ReturnType<typeof useTranslation>['t']) {
  const order = bytes > 0 ? Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))) : 0
  return t('subscriptionOperator.units.' + units[order], { amount: format.format(bytes / (1024 ** order)) })
}

export function SubscriptionTrafficUsage({ item }: { item: Pick<Subscription, 'used_traffic' | 'traffic_limit'> }) {
  const { t, i18n } = useTranslation()
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 2 })
  const used = item.used_traffic == null ? t('subscriptionBrowse.unknown') : trafficAmount(item.used_traffic, format, t)
  const limit = item.traffic_limit ? trafficAmount(item.traffic_limit, format, t) : t('unlimited')
  const ratio = item.traffic_limit && item.used_traffic != null ? Math.min(100, 100 * item.used_traffic / item.traffic_limit) : null
  return <div className="relative text-sm tabular-nums">
    <span aria-label={t('subscriptionBrowse.trafficPair', { used, limit })}>{used} / {item.traffic_limit ? limit : '∞'}</span>
    {ratio !== null && <Progress aria-label={t('subscriptionBrowse.traffic')} value={ratio} className="absolute inset-x-0 -bottom-1.5 h-1" />}
  </div>
}
