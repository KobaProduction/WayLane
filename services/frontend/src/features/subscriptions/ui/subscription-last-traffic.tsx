import { ArrowDownUp, RefreshCw, type LucideIcon } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { type Subscription } from '@/entities/subscription'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/ui/tooltip'
import { minuteMs, trafficAge } from '../model/traffic-age'

const listeners = new Set<() => void>()
let timer: number

function subscribeMinute(notify: () => void) {
  listeners.add(notify)
  if (listeners.size === 1) timer = window.setInterval(() => listeners.forEach(tick => tick()), minuteMs)
  return () => {
    listeners.delete(notify)
    if (!listeners.size) window.clearInterval(timer)
  }
}

type ActivityItem = Pick<Subscription, 'last_traffic_at' | 'last_refresh_at'>

function ActivityLabel({ icon: Icon, label, compact }: { icon: LucideIcon; label: string; compact: boolean }) {
  if (!compact) return <dt className="text-muted-foreground">{label}</dt>
  return <dt className="text-muted-foreground">
    <Tooltip>
      <TooltipTrigger asChild><span tabIndex={0} className="flex items-center">
        <Icon className="size-3.5" aria-hidden="true" /><span className="sr-only">{label}</span>
      </span></TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  </dt>
}

export function SubscriptionActivity({ item, compact = false }: { item: ActivityItem; compact?: boolean }) {
  const { t, i18n } = useTranslation()
  const refresh = item.last_refresh_at
  const row = compact ? 'flex items-center justify-center gap-1.5' : 'flex flex-wrap gap-x-2'
  return <dl className="space-y-1 text-xs tabular-nums">
    <div className={row}>
      <ActivityLabel icon={ArrowDownUp} label={t('subscriptionOperator.trafficAt')} compact={compact} />
      <dd><SubscriptionLastTraffic item={item} /></dd>
    </div>
    <div className={row}>
      <ActivityLabel icon={RefreshCw} label={t('subscriptionOperator.refreshAt')} compact={compact} />
      <dd className={compact ? 'text-muted-foreground' : undefined}>
        {refresh ? <time dateTime={refresh}>{new Date(refresh).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' })}</time> : '—'}
      </dd>
    </div>
  </dl>
}

function SubscriptionLastTraffic({ item }: { item: Pick<Subscription, 'last_traffic_at'> }) {
  const { t, i18n } = useTranslation()
  const value = item.last_traffic_at
  const timestamp = value ? Date.parse(value) : NaN
  const minutes = useSyncExternalStore(subscribeMinute, () => Math.floor((Date.now() - timestamp) / minuteMs))
  if (!value || !Number.isFinite(timestamp))
    return <span className="text-muted-foreground text-xs">{t('subscriptionOperator.noTraffic')}</span>

  return <Tooltip>
    <TooltipTrigger asChild>
      <time dateTime={value} tabIndex={0} className="rounded-sm tabular-nums">
        {trafficAge(minutes, i18n.language)}
      </time>
    </TooltipTrigger>
    <TooltipContent>{new Date(timestamp).toLocaleString(i18n.language)}</TooltipContent>
  </Tooltip>
}
