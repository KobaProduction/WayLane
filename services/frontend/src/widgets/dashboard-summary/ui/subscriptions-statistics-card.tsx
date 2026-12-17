import { UserCheck, UsersIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SystemSubscriptionsStats } from '@/shared/api/generated'
import { Badge } from '@/shared/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card'

type StatisticsData = SystemSubscriptionsStats | undefined

const statusRows = [
  { key: 'active_subscriptions', label: 'statistics.activeSubscriptions', dot: null },
  { key: 'online_subscriptions', label: 'statistics.onlineSubscriptions', dot: 'bg-green-600' },
  { key: 'expired_subscriptions', label: 'statistics.expiredSubscriptions', dot: 'bg-orange-600' },
  { key: 'limited_subscriptions', label: 'statistics.limitedSubscriptions', dot: 'bg-red-600' },
  { key: 'on_hold_subscriptions', label: 'statistics.onHoldSubscriptions', dot: 'bg-purple-600' },
  { key: 'disabled_subscriptions', label: 'statistics.disabledSubscriptions', dot: 'bg-slate-600' },
] as const

type StatusRow = typeof statusRows[number]

function percentOf(value: number | undefined, denominator: number) {
  if (!denominator || value === undefined || value <= 0) return null
  return Math.round((value / denominator) * 100)
}

function StatisticRow({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-row items-center gap-2 rounded-lg border p-3 shadow-sm md:gap-3 md:p-4">
      {icon}
      <span className="truncate text-sm md:text-base">{label}</span>
      {children}
    </div>
  )
}

function TotalSubscriptions({ label, value }: { label: string; value: number }) {
  return (
    <StatisticRow label={label} icon={<UsersIcon className="text-muted-foreground size-5 md:size-6" />}>
      <span className="ms-auto text-sm font-bold md:text-base">{value}</span>
    </StatisticRow>
  )
}

function CountWithShare({ value, percent }: { value: number; percent: number | null }) {
  return (
    <div className="ms-auto flex items-center gap-2">
      {percent !== null && (
        <Badge variant="secondary" className="text-[10px] md:text-xs">
          {percent}%
        </Badge>
      )}
      <span className="text-sm font-bold md:text-base">{value}</span>
    </div>
  )
}

function SubscriptionStatusIcon({ dot }: { dot: StatusRow['dot'] }) {
  if (!dot) return <UserCheck className="text-muted-foreground size-5 md:size-6" />
  return <div className={`size-2 rounded-full ${dot} md:size-3`} />
}

function SubscriptionStatus({ row, data, label }: { row: StatusRow; data: StatisticsData; label: string }) {
  const value = data?.[row.key]
  const denominator = row.key === 'online_subscriptions' ? data?.active_subscriptions : data?.total_subscriptions
  return (
    <StatisticRow label={label} icon={<SubscriptionStatusIcon dot={row.dot} />}>
      <CountWithShare value={value || 0} percent={percentOf(value, denominator ?? 0)} />
    </StatisticRow>
  )
}

export default function SubscriptionStatisticsCard({ data }: { data: StatisticsData }) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="truncate">{t('statistics.subscriptions')}</CardTitle>
        <CardDescription className="truncate">{t('monitorSubscriptions')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <TotalSubscriptions label={t('statistics.subscriptions')} value={data?.total_subscriptions ?? 0} />
        {statusRows.map(row => (
          <SubscriptionStatus key={row.key} row={row} data={data} label={t(row.label)} />
        ))}
      </CardContent>
    </Card>
  )
}
