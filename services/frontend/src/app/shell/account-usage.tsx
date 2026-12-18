import type { AdminDetails } from '@/shared/api/generated'
import { formatBytes } from '@/shared/lib/formatByte'
import { statusColors } from '@/shared/lib/status-colors'
import { Progress } from '@/shared/ui/progress'
import { ChartNoAxesColumn, ChartPie, Ticket, type LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { getEffectiveLimits, getProgressPct, isLimitActive } from './account-summary'

type UsageMetric = {
  label: string
  icon: LucideIcon
  value: string
  progress: number | null
}

const trafficText = (used: number, limit: number | null) =>
  isLimitActive(limit) ? `${formatBytes(used)} / ${formatBytes(limit)}` : formatBytes(used)
const subscriptionCountText = (used: number, limit: number | null) => isLimitActive(limit) ? `${used} / ${limit}` : String(used)
const progress = (used: number, limit: number | null) => isLimitActive(limit) ? getProgressPct(used, limit) : null

function accountMetrics(admin: AdminDetails): UsageMetric[] {
  const { dataLimit, maxSubscriptions } = getEffectiveLimits(admin)
  const traffic = admin.used_traffic ?? 0
  const subscriptions = admin.total_users ?? 0
  return [
    { label: 'admins.used.traffic', icon: ChartPie, value: trafficText(traffic, dataLimit), progress: progress(traffic, dataLimit) },
    { label: 'statistics.totalUsage', icon: ChartNoAxesColumn, value: formatBytes(admin.lifetime_used_traffic || 0), progress: null },
    { label: 'admins.total.subscriptions', icon: Ticket, value: subscriptionCountText(subscriptions, maxSubscriptions), progress: progress(subscriptions, maxSubscriptions) },
  ]
}

export function HeaderAccountUsage({ admin }: { admin: AdminDetails }) {
  const { dataLimit } = getEffectiveLimits(admin)
  return <>
    <ChartPie className="size-3" />
    <MetricValue>{trafficText(admin.used_traffic ?? 0, dataLimit)}</MetricValue>
  </>
}

function MetricValue({ children }: { children: string }) {
  return <span dir="ltr" style={{ unicodeBidi: 'isolate' }}>{children}</span>
}

function AccountMetric({ metric, compact, color }: { metric: UsageMetric; compact: boolean; color?: string }) {
  const { t } = useTranslation()
  return (
    <div className={compact ? 'space-y-1' : 'flex flex-col gap-1'}>
      {compact ? <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{t(metric.label)}</span>
        <span className="font-medium"><MetricValue>{metric.value}</MetricValue></span>
      </div> : <div className="flex items-center gap-2">
        <metric.icon className="size-3" aria-hidden="true" />
        <span>{t(metric.label)}:{' '}<MetricValue>{metric.value}</MetricValue></span>
      </div>}
      {metric.progress !== null && <Progress indicatorClassName={color} value={metric.progress} className="h-1" />}
    </div>
  )
}

export function AccountUsage({ admin, compact = false }: { admin: AdminDetails; compact?: boolean }) {
  const color = statusColors[admin.status ?? 'active']?.sliderColor
  return (
    <div className={compact ? 'space-y-2' : 'text-muted-foreground flex flex-col gap-1 text-xs'}>
      {accountMetrics(admin).map(metric => <AccountMetric key={metric.label} metric={metric} compact={compact} color={color} />)}
    </div>
  )
}
