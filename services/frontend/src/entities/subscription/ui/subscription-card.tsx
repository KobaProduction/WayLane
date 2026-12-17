import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/shared/ui/badge'
import type { Subscription } from '../model/subscription'

interface Props {
  item: Subscription
  selection?: ReactNode
  copy: ReactNode
  actions: ReactNode
}

export function SubscriptionCard({ item, selection, copy, actions }: Props) {
  const { t } = useTranslation()
  return (
    <article className="bg-card space-y-3 rounded-lg border p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {selection}
        <div className="min-w-0 flex-1">
          <p className="text-muted-foreground mb-1 text-xs">{t('subscriptionUuid')}</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 break-all text-xs sm:text-sm">{item.uuid}</code>
            {copy}
          </div>
        </div>
        <Badge variant={item.entitlement === 'active' ? 'default' : 'secondary'}>{t(`subscriptionState_${item.entitlement}`)}</Badge>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-muted-foreground text-xs">{t('subscriptionExpiry')}</dt><dd>{item.expire_at ? new Date(item.expire_at).toLocaleDateString() : t('unlimited')}</dd></div>
        <div><dt className="text-muted-foreground text-xs">{t('subscriptionDevices')}</dt><dd>{item.device_limit ?? t('unlimited')}</dd></div>
        <div><dt className="text-muted-foreground text-xs">{t('subscriptionTraffic')}</dt><dd>{item.traffic_limit ? `${(item.traffic_limit / (1024 ** 3)).toFixed(2)} GB` : t('unlimited')}</dd></div>
        <div><dt className="text-muted-foreground text-xs">{t('subscriptionTechnicalStatus', { defaultValue: 'Technical status' })}</dt><dd>{item.technical_status || '—'}</dd></div>
      </dl>
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        {actions}
      </div>
    </article>
  )
}
