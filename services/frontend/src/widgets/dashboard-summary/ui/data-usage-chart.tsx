import DenseChartAreaHint from '@/shared/ui/dense-chart-area-hint'
import PeriodSelector from '@/shared/ui/period-selector'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/shared/ui/card'
import { ChartConfig, ChartContainer, ChartTooltip } from '@/shared/ui/chart'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Skeleton } from '@/shared/ui/skeleton'
import { useChartViewType } from '@/shared/lib/use-chart-view-type'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Period, useGetSubscriptionUsageMetrics, SubscriptionUsageStat } from '@/shared/api/generated'
import {
  CHART_PERIOD_OVERRIDE_AUTO,
  type ChartPeriodOverride,
  formatChartPeriodQuantity,
  formatPeriodLabelForPeriod,
  formatTooltipDate,
  getChartQueryRangeFromShortcut,
  getChartXAxisInterval,
  resolvePeriodOverride,
} from '@/shared/lib/chart-period-utils'
import { getChartRenderFlags } from '@/shared/lib/chart-performance'
import { formatBytes } from '@/shared/lib/formatByte'
import { SearchXIcon, TrendingDown, TrendingUp } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from 'recharts'

type PeriodOption = {
  label: string
  value: string
  period: Period
  hours?: number
  days?: number
  months?: number
  allTime?: boolean
}

const PERIOD_KEYS: Array<{
  key: string
  period: Period
  amount?: number
  unit?: 'hour' | 'day' | 'month'
  allTime?: boolean
}> = [
  { key: '1h', period: 'minute' as Period, amount: 1, unit: 'hour' },
  { key: '2h', period: 'hour' as Period, amount: 2, unit: 'hour' },
  { key: '4h', period: 'hour' as Period, amount: 4, unit: 'hour' },
  { key: '6h', period: 'hour' as Period, amount: 6, unit: 'hour' },
  { key: '12h', period: 'hour' as Period, amount: 12, unit: 'hour' },
  { key: '24h', period: 'hour' as Period, amount: 24, unit: 'hour' },
  { key: '2d', period: 'day' as Period, amount: 2, unit: 'day' },
  { key: '3d', period: 'day' as Period, amount: 3, unit: 'day' },
  { key: '5d', period: 'day' as Period, amount: 5, unit: 'day' },
  { key: '7d', period: 'day' as Period, amount: 7, unit: 'day' },
  { key: '14d', period: 'day' as Period, amount: 14, unit: 'day' },
  { key: '1m', period: 'day' as Period, amount: 1, unit: 'month' },
  { key: '3m', period: 'day' as Period, amount: 3, unit: 'month' },
  { key: 'all', period: 'day' as Period, allTime: true },
]

const transformUsageData = (
  apiData: { stats: SubscriptionUsageStat[] },
  period: Period,
  locale: string = 'en',
  rangeHint?: { hours?: number; days?: number; months?: number; allTime?: boolean },
) => {
  if (!apiData?.stats || !Array.isArray(apiData.stats)) {
    return []
  }

  return apiData.stats.map((stat: SubscriptionUsageStat) => {
    const displayLabel = formatPeriodLabelForPeriod(stat.period_start, period, locale, rangeHint)

    return {
      date: displayLabel,
      traffic: stat.total_traffic || 0,
      period_start: stat.period_start, // Keep original for tooltip
    }
  })
}

const chartConfig = {
  traffic: {
    label: 'traffic',
    color: 'hsl(var(--foreground))',
  },
} satisfies ChartConfig

type BarTooltipDatum = {
  date: string
  traffic: number
  period_start?: string
}

interface CustomBarTooltipProps {
  active?: boolean
  payload?: Array<{ payload: BarTooltipDatum }>
  period?: Period
}

function CustomBarTooltip({ active, payload, period }: CustomBarTooltipProps) {
  const { t, i18n } = useTranslation()
  if (!active || !payload || !payload.length) return null
  const data = payload[0].payload
  const formattedDate = data.period_start ? formatTooltipDate(data.period_start, period ?? Period.hour, i18n.language) : String(data.date ?? '')

  const isRTL = i18n.language === 'fa'

  return (
    <div className={`border-border from-background to-muted/80 min-w-[160px] rounded border bg-gradient-to-br p-2 text-xs shadow ${isRTL ? 'text-right' : 'text-left'}`} dir={isRTL ? 'rtl' : 'ltr'}>
      <div className={`mb-1 text-xs font-semibold ${isRTL ? 'text-right' : 'text-left'}`}>
        {t('statistics.date', { defaultValue: 'Date' })}:{' '}
        <span dir="ltr" className="inline-block">
          {formattedDate}
        </span>
      </div>
      <div className="flex flex-col gap-0.5 text-xs">
        <div>
          <span className="text-foreground font-medium">{t('statistics.totalUsage', { defaultValue: 'Total Usage' })}:</span>
          <span dir="ltr" className={isRTL ? 'mr-1' : 'ml-1'}>
            {formatBytes(data.traffic)}
          </span>
        </div>
      </div>
    </div>
  )
}

type PeriodTranslation = ReturnType<typeof useTranslation>['t']
type UsagePoint = ReturnType<typeof transformUsageData>[number]

function periodOptions(t: PeriodTranslation): PeriodOption[] {
  const localize = (option: (typeof PERIOD_KEYS)[number]): PeriodOption => ({
    label: typeof option.amount === 'number' && option.unit ? formatChartPeriodQuantity(option.amount, option.unit, t) : '',
    value: option.key,
    period: option.period,
    hours: option.unit === 'hour' ? option.amount : undefined,
    days: option.unit === 'day' ? option.amount : undefined,
    months: option.unit === 'month' ? option.amount : undefined,
  })
  return [
    ...PERIOD_KEYS.filter(option => !option.allTime).map(localize),
    { label: t('alltime', { defaultValue: 'All Time' }), value: 'all', period: 'day', allTime: true },
  ]
}

function findUsagePeriod(options: PeriodOption[], value: string) {
  return options.find(option => option.value === value)
    ?? (value === '30d' ? options.find(option => option.value === '1m') : undefined)
    ?? options.find(option => option.value === '7d')
    ?? options[0]
}

function useDataUsagePeriods() {
  const { t } = useTranslation()
  const options = useMemo(() => periodOptions(t), [t])
  const [periodOption, setPeriodOption] = useState(() => findUsagePeriod(options, '7d'))
  const [periodOverride, setPeriodOverride] = useState<ChartPeriodOverride>(CHART_PERIOD_OVERRIDE_AUTO)
  useEffect(() => setPeriodOption(previous => findUsagePeriod(options, previous.value)), [options])
  return {
    options, periodOption, periodOverride, setPeriodOverride,
    selectPeriod: (value: string) => {
      const match = options.find(option => option.value === value)
      if (match) setPeriodOption(match)
    },
  }
}

function normalizeUsageStats(stats: unknown): SubscriptionUsageStat[] {
  if (Array.isArray(stats)) return stats
  if (!stats || typeof stats !== 'object') return []
  const groups = stats as Record<string, SubscriptionUsageStat[]>
  return groups['-1'] || groups[Object.keys(groups)[0]] || []
}

function useDataUsageQuery(adminUsername: string | undefined, model: ReturnType<typeof useDataUsagePeriods>) {
  const { i18n } = useTranslation()
  const { periodOption, periodOverride } = model
  const range = useMemo(
    () => getChartQueryRangeFromShortcut(periodOption.value, new Date(), { minuteForOneHour: true, periodOverride: resolvePeriodOverride(periodOverride) }),
    [periodOption.value, periodOverride],
  )
  const { period: activePeriod, startDate: start, endDate: end } = range
  const params = useMemo(() => ({ ...(adminUsername ? { admin: [adminUsername] } : {}), period: activePeriod, start, end }), [adminUsername, activePeriod, start, end])
  const { data, isLoading } = useGetSubscriptionUsageMetrics(params, { query: { refetchInterval: 1000 * 60 * 5 } })
  const chartData = useMemo(() => transformUsageData({ stats: normalizeUsageStats(data?.stats) }, activePeriod, i18n.language, periodOption),
    [data?.stats, activePeriod, i18n.language, periodOption])
  return { chartData, activePeriod, isLoading }
}

function dataUsageTrend(data: UsagePoint[]) {
  if (data.length < 2) return null
  const last = data[data.length - 1]?.traffic || 0
  const previous = data[data.length - 2]?.traffic || 0
  return previous === 0 ? null : ((last - previous) / previous) * 100
}

function dataUsageTotal(data: UsagePoint[]) {
  if (!data.length) return '0 B'
  return formatBytes(data.reduce((sum, point) => sum + (point.traffic || 0), 0), 2)
}

function DataUsageToolbar({ model }: { model: ReturnType<typeof useDataUsagePeriods> }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const { options, periodOption, periodOverride, setPeriodOverride, selectPeriod } = model
  return (
    <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1">
        <CardTitle>{t('admins.used.traffic', { defaultValue: 'Traffic Usage' })}</CardTitle>
        <CardDescription className="mt-1.5">{t('admins.monitor.traffic', { defaultValue: 'Monitor admin traffic usage over time' })}</CardDescription>
      </div>
      <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
        <Select
          value={periodOption.value}
          onValueChange={selectPeriod}
        >
          <SelectTrigger className={`h-9 min-w-0 flex-1 px-2 py-0 text-xs sm:w-32 sm:flex-none ${dir === 'rtl' ? 'text-right' : ''}`} dir={dir}>
            <SelectValue>{periodOption.label}</SelectValue>
          </SelectTrigger>
          <SelectContent dir={dir}>
            {options.map(opt => (
              <SelectItem key={opt.value} value={opt.value} className={dir === 'rtl' ? 'text-right' : ''}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <PeriodSelector value={periodOverride} onValueChange={setPeriodOverride} />
      </div>
    </CardHeader>
  )
}

function DataUsageSkeleton() {
  return (
    <div className="mx-auto w-full max-w-7xl">
      <div className="max-h-[320px] min-h-[200px] w-full">
        <div className="flex h-full flex-col">
          <div className="flex-1">
            <div className="flex h-full items-end justify-center">
              <div className="flex h-48 items-end gap-2">
                {[1, 2, 3, 4, 5, 6, 7].map(i => (
                  <Skeleton key={i} className={`w-8 rounded-t-lg ${i === 4 ? 'h-32' : i === 3 || i === 5 ? 'h-24' : i === 2 || i === 6 ? 'h-16' : 'h-20'}`} />
                ))}
              </div>
            </div>
          </div>
          <div className="mt-4 flex justify-between">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 w-16" />
          </div>
        </div>
      </div>
    </div>
  )
}

function NoUsageData() {
  const { t } = useTranslation()
  return (
    <div className="text-muted-foreground mt-16 flex min-h-[200px] flex-col items-center justify-center gap-4">
      <SearchXIcon className="size-16" strokeWidth={1} />
      {t('admins.monitor.no_traffic', { defaultValue: 'No traffic data available' })}
    </div>
  )
}

function DataUsageFooter({ chartData }: { chartData: UsagePoint[] }) {
  const { t } = useTranslation()
  const trend = useMemo(() => dataUsageTrend(chartData), [chartData])
  const totalUsageDuringPeriod = useMemo(() => dataUsageTotal(chartData), [chartData])
  return (
    <CardFooter className="mt-0 flex-col items-start gap-2 pt-2 text-sm sm:pt-4">
      {chartData.length > 0 && trend !== null && trend > 0 && (
        <div className="flex gap-2 leading-none font-medium text-green-600 dark:text-green-400">
          {t('subscriptionsTable.trendingUp', { defaultValue: 'Trending up by' })} {trend.toFixed(1)}% <TrendingUp className="h-4 w-4" />
        </div>
      )}
      {chartData.length > 0 && trend !== null && trend < 0 && (
        <div className="flex gap-2 leading-none font-medium text-red-600 dark:text-red-400">
          {t('subscriptionsTable.trendingDown', { defaultValue: 'Trending down by' })} {Math.abs(trend).toFixed(1)}% <TrendingDown className="h-4 w-4" />
        </div>
      )}
      {chartData.length > 0 && (
        <div className="text-muted-foreground leading-none">
          {t('statistics.usageDuringPeriod', { defaultValue: 'Usage During Period' })}:{' '}
          <span dir="ltr" className="font-mono">
            {totalUsageDuringPeriod}
          </span>
        </div>
      )}
      <div className="text-muted-foreground leading-none">{t('statistics.trafficUsageDescription', { defaultValue: 'Total traffic usage across all servers' })}</div>
    </CardFooter>
  )
}

type DataUsageQuery = ReturnType<typeof useDataUsageQuery>

const usageChartMargin = { top: 16, right: 4, left: 4, bottom: 8 }
const usageXAxis = {
  dataKey: 'date', tickLine: false, tickMargin: 10, axisLine: false, angle: 0,
  textAnchor: 'middle' as const, height: 30, minTickGap: 28, tick: { fontSize: 10 },
  tickFormatter: (value: string) => value || '',
}
const usageYAxis = {
  dataKey: 'traffic', tickLine: false, tickMargin: 4, axisLine: false, width: 40, tick: { fontSize: 10 },
  tickFormatter: (value: number) => formatBytes(value, 0, true).toString(),
}

function DataUsagePlot({ query, preference }: {
  query: DataUsageQuery; preference: ReturnType<typeof useDataUsagePeriods>
}) {
  const { chartData, activePeriod, isLoading } = query
  const { periodOption, periodOverride } = preference
  const chartViewType = useChartViewType()
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const xAxisInterval = useMemo(
    () => getChartXAxisInterval({
      dataLength: chartData.length, period: activePeriod,
      shortcut: periodOption.value, periodOverride: resolvePeriodOverride(periodOverride),
    }),
    [activePeriod, chartData.length, periodOption.value, periodOverride],
  )
  const { isAnimationActive, usePerBarRadius, areaCurveType } = useMemo(() => getChartRenderFlags(chartData.length), [chartData.length])
  if (isLoading) return <DataUsageSkeleton />
  if (!chartData.length) return <NoUsageData />
  return <>
    <DenseChartAreaHint pointCount={chartData.length} />
    <ChartContainer config={chartConfig} dir="ltr" className="h-[240px] w-full overflow-x-auto sm:h-[320px]">
      {chartViewType === 'area' ? (
        <AreaChart data={chartData} margin={usageChartMargin}>
          <defs>
            <linearGradient id="trafficAreaGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.35} />
              <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0.05} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis {...usageXAxis} interval={xAxisInterval} />
          <YAxis {...usageYAxis} domain={[0, 'auto']} />
          <ChartTooltip cursor={false} content={<CustomBarTooltip period={activePeriod} />} />
          <Area dataKey="traffic" type={areaCurveType} stroke="hsl(var(--primary))" strokeWidth={2}
            fill="url(#trafficAreaGradient)" dot={false} activeDot={false} isAnimationActive={isAnimationActive} />
        </AreaChart>
      ) : (
        <BarChart data={chartData} margin={usageChartMargin} barCategoryGap="10%"
          onMouseMove={usePerBarRadius ? state => {
            const index = typeof state.activeTooltipIndex === 'number' ? state.activeTooltipIndex : null
            if (index !== activeIndex) setActiveIndex(index)
          } : undefined}
          onMouseLeave={usePerBarRadius ? () => setActiveIndex(null) : undefined}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis {...usageXAxis} interval={xAxisInterval} />
          <YAxis {...usageYAxis} />
          <ChartTooltip cursor={false} content={<CustomBarTooltip period={activePeriod} />} />
          <Bar dataKey="traffic" radius={6} maxBarSize={48} fill="hsl(var(--primary))" isAnimationActive={isAnimationActive}>
            {usePerBarRadius && chartData.map((_, index) =>
              <Cell key={`cell-${index}`} fill={index === activeIndex ? 'hsl(var(--muted-foreground))' : 'hsl(var(--primary))'} />,
            )}
          </Bar>
        </BarChart>
      )}
    </ChartContainer>
  </>
}

export default function DataUsageChart({ adminUsername }: { adminUsername?: string }) {
  const preference = useDataUsagePeriods()
  const query = useDataUsageQuery(adminUsername, preference)
  return (
    <Card className="flex h-full flex-col justify-between overflow-hidden">
      <DataUsageToolbar model={preference} />
      <CardContent className="flex flex-1 flex-col justify-center overflow-hidden p-2 sm:p-6">
        <DataUsagePlot query={query} preference={preference} />
      </CardContent>
      <DataUsageFooter chartData={query.chartData} />
    </Card>
  )
}
