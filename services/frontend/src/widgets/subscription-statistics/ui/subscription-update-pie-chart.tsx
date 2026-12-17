import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ComponentProps } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, XAxis, YAxis, type TooltipProps } from 'recharts'
import { DateRange } from 'react-day-picker'
import { AlertTriangle, BarChart3, Calendar, PieChart as PieChartIcon, TrendingUp, Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { getChartSeriesColor } from '@/shared/lib/chart-colors'

import { AdminFilterCombobox } from '@/entities/administrator'
import { TimeRangeSelector } from '@/shared/ui/time-range-selector'
import { Badge } from '@/shared/ui/badge'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/shared/ui/card'
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/shared/ui/chart'
import { Skeleton } from '@/shared/ui/skeleton'
import SubscriptionUpdateStatsModal from './subscription-update-stats-modal'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useChartViewType } from '@/shared/lib/use-chart-view-type'
import {
  Period,
  type GetSubscriptionClientUpdateMetricsParams,
  type GetSubscriptionClientUpdateMetricsQueryResult,
  type SubscriptionUpdateChartSegment,
  useGetSubscriptionClientUpdateMetrics,
} from '@/shared/api/generated'
import {
  CHART_PERIOD_OVERRIDE_AUTO,
  type ChartPeriodOverride,
  formatPeriodLabelForPeriod,
  formatTooltipDate,
  getChartQueryRangeFromDateRange,
  getChartQueryRangeFromShortcut,
  getChartXAxisInterval,
  resolvePeriodOverride,
  TrafficShortcutKey,
} from '@/shared/lib/chart-period-utils'
import { getChartBrushWindow, getChartRenderFlags } from '@/shared/lib/chart-performance'
import { numberWithCommas } from '@/shared/lib/formatByte'

import ChartBrush from '@/shared/ui/chart-brush'
import DenseChartAreaHint from '@/shared/ui/dense-chart-area-hint'
import { EmptyState } from '@/shared/ui/empty-state'
import PeriodSelector from '@/shared/ui/period-selector'
import TimeSelector, { TRAFFIC_TIME_SELECTOR_SHORTCUTS } from '@/shared/ui/time-selector'

export interface SubscriptionUpdatePieChartProps {
  resolvedTheme: 'light' | 'dark'
  subscriptionUuid?: string
  adminId?: number
}

type SegmentWithColor = SubscriptionUpdateChartSegment & {
  key: string
  color: string
  count: number
  percentage: number
}

type ChartDataPoint = {
  time: string
  _period_start: string
  [key: string]: string | number
}

type AgentSeries = {
  key: string
  label: string
  color: string
}

type BarRadius = [number, number, number, number]
type CellRadiusProps = Partial<ComponentProps<typeof Cell>>

const BAR_RADIUS = 4
const SQUARE_RADIUS: BarRadius = [0, 0, 0, 0]
const getCellRadiusProps = (radius: BarRadius) => ({ radius }) as unknown as CellRadiusProps

const buildSegmentKey = (name: string, index: number) => {
  const sanitized = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

  return sanitized || `segment-${index}`
}

const formatPercentage = (value: number) => {
  if (value > 0 && value < 0.1) return '<0.1%'
  return `${value.toFixed(1)}%`
}

const getStackedBarRadius = (row: ChartDataPoint, seriesKey: string, stackSeries: AgentSeries[]): BarRadius => {
  const visibleSeries = stackSeries.filter(item => Number(row[item.key] || 0) > 0)
  const visibleIndex = visibleSeries.findIndex(item => item.key === seriesKey)

  if (visibleIndex < 0) return SQUARE_RADIUS
  if (visibleSeries.length === 1) return [BAR_RADIUS, BAR_RADIUS, BAR_RADIUS, BAR_RADIUS]

  const isBottomSegment = visibleIndex === 0
  const isTopSegment = visibleIndex === visibleSeries.length - 1

  return [isTopSegment ? BAR_RADIUS : 0, isTopSegment ? BAR_RADIUS : 0, isBottomSegment ? BAR_RADIUS : 0, isBottomSegment ? BAR_RADIUS : 0]
}

function PieTooltip({
  active,
  payload,
}: {
  active?: boolean
  payload?: Array<{
    payload: {
      agent: string
      updates: number
      percentage: number
      fill: string
    }
  }>
}) {
  const { t } = useTranslation()

  if (!active || !payload || !payload.length) return null

  const data = payload[0].payload
  const { agent, updates, percentage, fill } = data

  return (
    <div className="bg-background/95 rounded-lg border p-3 shadow-lg backdrop-blur-sm">
      <div className="flex items-center gap-2">
        <div className="border-border/20 h-3 w-3 rounded-full border" style={{ backgroundColor: fill }} />
        <span className="text-foreground text-sm font-medium">{agent}</span>
      </div>
      <div className="mt-2 space-y-1">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <Users className="text-muted-foreground h-3 w-3" />
            <span className="text-muted-foreground text-xs">{t('statistics.subscriptions')}</span>
          </div>
          <span className="text-foreground font-mono text-sm font-semibold">{numberWithCommas(updates)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground text-xs">{t('statistics.percentage')}</span>
          <Badge variant="secondary" className="text-xs font-medium">
            {formatPercentage(percentage)}
          </Badge>
        </div>
      </div>
    </div>
  )
}

function SeriesTooltip({
  active,
  payload,
  period,
  seriesByKey,
}: TooltipProps<number, string> & {
  period: Period
  seriesByKey: Record<string, AgentSeries>
}) {
  const { t, i18n } = useTranslation()

  if (!active || !payload || !payload.length) return null

  const data = payload[0].payload as ChartDataPoint
  const formattedDate = data._period_start ? formatTooltipDate(data._period_start, period, i18n.language) : data.time
  const rows = payload
    .map(item => {
      const key = String(item.dataKey || '')
      return {
        key,
        label: seriesByKey[key]?.label || key,
        color: item.color || seriesByKey[key]?.color || 'hsl(var(--primary))',
        value: Number(item.value || 0),
      }
    })
    .filter(item => item.value > 0)
    .sort((a, b) => b.value - a.value)

  const total = rows.reduce((sum, item) => sum + item.value, 0)
  const visibleRows = rows.slice(0, 8)

  return (
    <div className="border-border bg-background max-w-[300px] min-w-[180px] rounded border p-2 text-xs shadow">
      <div className="text-muted-foreground mb-1 text-center font-semibold">
        <span dir="ltr">{formattedDate}</span>
      </div>
      <div className="text-muted-foreground mb-2 flex items-center justify-center gap-1">
        <span>{t('statistics.totalSubscriptions')}:</span>
        <span dir="ltr" className="text-foreground font-mono font-semibold">
          {total.toLocaleString()}
        </span>
      </div>
      <div className="grid gap-1">
        {visibleRows.map(item => (
          <div key={item.key} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ backgroundColor: item.color }} />
              <span className="truncate">{item.label}</span>
            </span>
            <span dir="ltr" className="shrink-0 font-mono font-semibold">
              {item.value.toLocaleString()}
            </span>
          </div>
        ))}
        {rows.length > 0 && <div className="text-muted-foreground pt-1 text-center text-[10px]">{t('statistics.clickForMore', { defaultValue: 'Click for more details' })}</div>}
      </div>
    </div>
  )
}

function useUpdateChartView(adminId?: number) {
  const [chartView, setChartView] = useState<'bar' | 'pie'>('pie')
  const [selectedAdmin, setSelectedAdmin] = useState('all')
  const [selectedAdminId, setSelectedAdminId] = useState<number | null>(() => adminId ?? null)
  useEffect(() => { if (adminId != null) setSelectedAdminId(adminId) }, [adminId])
  return {
    chartView, setChartView, selectedAdmin, selectedAdminId, setSelectedAdminId,
    selectAdmin: (value: string) => {
      setSelectedAdmin(value)
      if (value === 'all') setSelectedAdminId(null)
    },
  }
}

function updateQueryRange(showCustomRange: boolean, range: DateRange | undefined, shortcut: TrafficShortcutKey, override: ChartPeriodOverride) {
  const periodOverride = resolvePeriodOverride(override)
  const options = { minuteForOneHour: true, periodOverride }
  if (showCustomRange && range?.from && range?.to) return getChartQueryRangeFromDateRange(range, shortcut, options)
  const resolved = getChartQueryRangeFromShortcut(shortcut, new Date(), options)
  return !periodOverride && shortcut === 'all' ? { ...resolved, period: Period.month } : resolved
}

function useUpdateChartRange() {
  const [selectedTime, setSelectedTime] = useState<TrafficShortcutKey>('1m')
  const [periodOverride, setPeriodOverride] = useState<ChartPeriodOverride>(CHART_PERIOD_OVERRIDE_AUTO)
  const [showCustomRange, setShowCustomRange] = useState(false)
  const [customRange, setCustomRange] = useState<DateRange>()
  const queryRange = useMemo(() => updateQueryRange(showCustomRange, customRange, selectedTime, periodOverride), [showCustomRange, customRange, selectedTime, periodOverride])
  return {
    selectedTime, periodOverride, setPeriodOverride, showCustomRange, customRange, queryRange,
    ...rangeActions({ setSelectedTime, setShowCustomRange, setCustomRange, showCustomRange }),
  }
}

function rangeActions({ setSelectedTime, setShowCustomRange, setCustomRange, showCustomRange }: {
  setSelectedTime: (value: TrafficShortcutKey) => void; setShowCustomRange: (value: boolean) => void
  setCustomRange: (value: DateRange | undefined) => void; showCustomRange: boolean
}) {
  return {
    handleTimeSelect: (value: string) => {
      setSelectedTime(value as TrafficShortcutKey)
      setShowCustomRange(false)
      setCustomRange(undefined)
    },
    handleCustomRangeChange: (range: DateRange | undefined) => {
      setCustomRange(range)
      if (range?.from && range?.to) setShowCustomRange(true)
    },
    toggleRange: () => {
      setShowCustomRange(!showCustomRange)
      if (showCustomRange) setCustomRange(undefined)
    },
  }
}

type UpdateRangeModel = ReturnType<typeof useUpdateChartRange>
type ClientUpdateResponse = GetSubscriptionClientUpdateMetricsQueryResult

function useClientUpdateMetrics(props: SubscriptionUpdatePieChartProps, selectedAdminId: number | null, range: UpdateRangeModel['queryRange']) {
  const { subscriptionUuid } = props
  const { period, startDate: start, endDate: end } = range
  const params = useMemo<GetSubscriptionClientUpdateMetricsParams>(() => ({
    period, start, end,
    ...(subscriptionUuid ? { subscription_uuid: subscriptionUuid } : {}),
    ...(selectedAdminId != null ? { admin_id: selectedAdminId } : {}),
  }), [subscriptionUuid, selectedAdminId, period, start, end])
  return useGetSubscriptionClientUpdateMetrics(params, { query: { refetchInterval: 60_000 } })
}

function validMetric(value: unknown): number {
  return typeof value === 'number' && !Number.isNaN(value) ? value : 0
}

function coloredSegments(segments: SubscriptionUpdateChartSegment[] | undefined, dark: boolean): SegmentWithColor[] {
  return (segments ?? []).map((segment, index) => ({
    ...segment, key: buildSegmentKey(segment.name, index), percentage: validMetric(segment.percentage),
    count: validMetric(segment.count), color: getChartSeriesColor(index, dark),
  }))
}

function chartSeries(segments: SegmentWithColor[], stats: ClientUpdateResponse['stats'] | undefined, dark: boolean): AgentSeries[] {
  if (segments.length) return segments.map(segment => ({ key: segment.key, label: segment.name, color: segment.color }))
  const seen = new Map<string, AgentSeries>()
  for (const stat of stats ?? []) {
    const name = stat.agent || 'Unknown'
    const key = buildSegmentKey(name, seen.size)
    if (!seen.has(key)) seen.set(key, { key, label: name, color: getChartSeriesColor(seen.size, dark) })
  }
  return Array.from(seen.values())
}

type PeriodLabelHint = Parameters<typeof formatPeriodLabelForPeriod>[3]

function initializePeriodRow(start: string, period: Period, locale: string, hint: PeriodLabelHint, series: AgentSeries[]): ChartDataPoint {
  const row: ChartDataPoint = { time: formatPeriodLabelForPeriod(start, period, locale, hint), _period_start: start }
  for (const item of series) row[item.key] = 0
  return row
}

function chartTimeRows(stats: ClientUpdateResponse['stats'] | undefined, series: AgentSeries[], period: Period, locale: string, hint: PeriodLabelHint) {
  if (!stats?.length || !series.length) return []
  const keys = new Map(series.map(item => [item.label.toLowerCase(), item.key]))
  const periods = new Map<string, ChartDataPoint>()
  for (const stat of stats) {
    const start = String(stat.period_start)
    const key = keys.get((stat.agent || 'Unknown').toLowerCase())
    if (!key) continue
    const row = periods.get(start) ?? initializePeriodRow(start, period, locale, hint, series)
    row[key] = Number(row[key] || 0) + Number(stat.count || 0)
    periods.set(start, row)
  }
  return Array.from(periods.values()).sort((a, b) => String(a._period_start).localeCompare(String(b._period_start)))
}

function useChartDataset(data: ClientUpdateResponse | undefined, dark: boolean, range: UpdateRangeModel) {
  const { t, i18n } = useTranslation()
  const { selectedTime, showCustomRange, customRange } = range
  const activePeriod = range.queryRange.period
  const segments = useMemo(() => coloredSegments(data?.segments, dark), [data?.segments, dark])
  const series = useMemo(() => chartSeries(segments, data?.stats, dark), [segments, data?.stats, dark])
  const seriesByKey = useMemo(() => Object.fromEntries(series.map(item => [item.key, item])), [series])
  const chartConfig = useMemo<ChartConfig>(() => ({
    updates: { label: t('statistics.totalSubscriptions') },
    ...Object.fromEntries(series.map(item => [item.key, { label: item.label, color: item.color }])),
  }), [series, t])
  const timeSeriesData = useMemo(() => chartTimeRows(data?.stats, series, activePeriod, i18n.language, {
    shortcut: showCustomRange ? undefined : selectedTime, customRange: showCustomRange ? customRange : undefined,
  }), [data?.stats, series, activePeriod, i18n.language, showCustomRange, selectedTime, customRange])
  return { segments, series, seriesByKey, chartConfig, timeSeriesData, activePeriod }
}

function getPiePadding(slices: { updates: number }[]) {
  const valid = slices.filter(slice => slice.updates > 0)
  if (valid.length <= 1) return 0
  const total = valid.reduce((sum, slice) => sum + slice.updates, 0)
  if (total <= 0) return 0
  const smallestAngle = Math.min(...valid.map(slice => slice.updates / total * 360))
  return Math.max(0, Math.min(3, 36 / valid.length, smallestAngle * 0.7))
}

type ClientUpdateDataset = ReturnType<typeof useChartDataset>

function useChartSummaries(view: 'pie' | 'bar', dataset: ClientUpdateDataset, total: number) {
  const { segments, timeSeriesData, series } = dataset
  const pieChartData = useMemo(() => segments.map(segment => ({
    segmentKey: segment.key, agent: segment.name, updates: segment.count, percentage: segment.percentage, fill: segment.color,
  })), [segments])
  const piePaddingAngle = useMemo(() => getPiePadding(pieChartData), [pieChartData])
  const leadingSegment = useMemo(() => [...segments].sort((a, b) => b.count - a.count)[0], [segments])
  const hasPieData = segments.some(segment => segment.count > 0)
  const hasBarData = timeSeriesData.length > 0
  const periodTotal = useMemo(() => view === 'bar'
    ? (hasBarData ? sumTimeline(timeSeriesData, series) : null)
    : (hasPieData ? total : null), [view, hasBarData, timeSeriesData, series, hasPieData, total])
  return { pieChartData, piePaddingAngle, leadingSegment, hasPieData, hasBarData, periodTotal, total, pieStrokeWidth: pieChartData.length > 16 ? 1 : 2 }
}

function sumTimeline(rows: ChartDataPoint[], series: AgentSeries[]) {
  return rows.reduce((sum, row) => sum + series.reduce((rowSum, item) => rowSum + Number(row[item.key] || 0), 0), 0)
}

function useChartWidth() {
  const [width, setWidth] = useState(() => typeof window !== 'undefined' ? window.innerWidth : 1024)
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  return width
}

function useTimelineRendering(range: UpdateRangeModel, dataset: ClientUpdateDataset) {
  const { activePeriod, timeSeriesData, series } = dataset
  const { periodOverride, selectedTime, showCustomRange, customRange } = range
  const windowWidth = useChartWidth()
  const xAxisInterval = useMemo(() => getChartXAxisInterval({
    dataLength: timeSeriesData.length, period: activePeriod, shortcut: selectedTime, windowWidth,
    customRange: showCustomRange ? customRange : undefined, periodOverride: resolvePeriodOverride(periodOverride),
  }), [activePeriod, customRange, selectedTime, showCustomRange, timeSeriesData.length, windowWidth, periodOverride])
  const flags = useMemo(() => getChartRenderFlags(timeSeriesData.length, series.length), [timeSeriesData.length, series.length])
  const brushWindow = useMemo(() => getChartBrushWindow(timeSeriesData.length, series.length), [series.length, timeSeriesData.length])
  return { xAxisInterval, ...flags, brushWindow }
}

function clickedTimePoint(data: unknown, rows: ChartDataPoint[], series: AgentSeries[]) {
  const click = data as { activeTooltipIndex?: unknown; activePayload?: { payload?: unknown }[] } | null
  const clicked = typeof click?.activeTooltipIndex === 'number' ? click.activeTooltipIndex : -1
  const point = (click?.activePayload?.[0]?.payload ?? (clicked >= 0 ? rows[clicked] : undefined)) as ChartDataPoint | undefined
  if (!point || !series.some(item => Number(point[item.key] || 0) > 0)) return undefined
  const index = clicked >= 0 ? clicked : rows.findIndex(item => item._period_start === point._period_start)
  return { point, index: index >= 0 ? index : 0 }
}

function useChartDetails(rows: ChartDataPoint[], series: AgentSeries[]) {
  const [modalOpen, setModalOpen] = useState(false)
  const [selectedData, setSelectedData] = useState<ChartDataPoint | null>(null)
  const [currentDataIndex, setCurrentDataIndex] = useState(0)
  const handleModalNavigate = useCallback((index: number) => {
    if (!rows[index]) return
    setCurrentDataIndex(index)
    setSelectedData(rows[index])
  }, [rows])
  const handleChartPointClick = useCallback((value: unknown) => {
    const target = clickedTimePoint(value, rows, series)
    if (!target) return
    setCurrentDataIndex(target.index)
    setSelectedData(target.point)
    setModalOpen(true)
  }, [rows, series])
  return { modalOpen, setModalOpen, selectedData, currentDataIndex, handleModalNavigate, handleChartPointClick }
}

function useSubscriptionUpdateChart(props: SubscriptionUpdatePieChartProps) {
  const view = useUpdateChartView(props.adminId)
  const range = useUpdateChartRange()
  const { data, isLoading, error } = useClientUpdateMetrics(props, view.selectedAdminId, range.queryRange)
  const dataset = useChartDataset(data, props.resolvedTheme === 'dark', range)
  const summaries = useChartSummaries(view.chartView, dataset, data?.total ?? 0)
  const timeline = useTimelineRendering(range, dataset)
  const details = useChartDetails(dataset.timeSeriesData, dataset.series)
  return { view, range, dataset, summaries, timeline, details, isLoading, error }
}

type UpdatesModel = ReturnType<typeof useSubscriptionUpdateChart>

function UpdateChartControls({ view, range }: Pick<UpdatesModel, 'view' | 'range'>) {
  const { t } = useTranslation()
  const chartViewType = useChartViewType()
  const { selectedAdmin, setSelectedAdminId, selectAdmin, chartView, setChartView } = view
  const { selectedTime, periodOverride, setPeriodOverride, showCustomRange, customRange, toggleRange, handleTimeSelect, handleCustomRangeChange } = range
  return (
    <div className="flex flex-1 flex-col gap-2 border-b px-4 py-3 xl:px-6 xl:py-4">
      <div className="flex min-w-0 flex-col justify-center gap-1 pt-2">
        <CardTitle className="mb-0.5 flex min-w-0 items-center gap-2">
          <Users className="text-muted-foreground h-4 w-4 shrink-0" />
          <span className="truncate">{t('statistics.subscriptionDistribution')}</span>
        </CardTitle>
        <CardDescription className="text-pretty">{t('statistics.subscriptionDistributionDescription')}</CardDescription>
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {t('statistics.subscriptionDistributionRetentionNote', {
              limit: 10,
              env: 'USER_SUBSCRIPTION_CLIENTS_LIMIT',
              defaultValue:
                'By default only the latest {{limit}} subscription updates are kept per user. Change this with {{env}} in your environment.',
            })}
          </span>
        </p>
      </div>
      <div className="flex w-full min-w-0 flex-col gap-2">
        <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <TimeSelector selectedTime={selectedTime} setSelectedTime={handleTimeSelect} shortcuts={TRAFFIC_TIME_SELECTOR_SHORTCUTS} maxVisible={5} className="w-full sm:w-fit" />
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <PeriodSelector value={periodOverride} onValueChange={setPeriodOverride} className="min-w-0 flex-1 sm:w-[7rem] sm:flex-none" />
            <button
              type="button"
              aria-label={t('statistics.customRange', { defaultValue: 'Custom Range' })}
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border ${showCustomRange ? 'bg-muted' : ''}`}
              onClick={toggleRange}
            >
              <Calendar className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex w-full items-center gap-2">
          <AdminFilterCombobox
            value={selectedAdmin}
            onValueChange={selectAdmin}
            onAdminSelect={admin => setSelectedAdminId(admin?.id ?? null)}
            className="min-w-0 flex-1 sm:w-[220px] sm:flex-none"
          />
          <div className="bg-muted/30 inline-flex h-8 shrink-0 items-center gap-1 rounded-md border p-1">
            <button
              type="button"
              aria-label={chartViewType === 'area' ? t('theme.chartViewArea', { defaultValue: 'Area chart' }) : t('statistics.barChart', { defaultValue: 'Bar chart' })}
              className={`inline-flex h-6 w-6 items-center justify-center rounded ${chartView === 'bar' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground'}`}
              onClick={() => setChartView('bar')}
            >
              <BarChart3 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('statistics.pieChart', { defaultValue: 'Pie chart' })}
              className={`inline-flex h-6 w-6 items-center justify-center rounded ${chartView === 'pie' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground'}`}
              onClick={() => setChartView('pie')}
            >
              <PieChartIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
      {showCustomRange && (
        <div className="flex w-full">
          <TimeRangeSelector onRangeChange={handleCustomRangeChange} initialRange={customRange} className="w-full" />
        </div>
      )}
    </div>
  )
}

function UpdatePeriodTotal({ isLoading, periodTotal }: { isLoading: boolean; periodTotal: number | null }) {
  const { t } = useTranslation()
  return (
    <div className="m-0 flex w-full flex-col justify-center gap-2 p-4 xl:w-auto xl:min-w-[180px] xl:border-l xl:p-5 xl:px-6">
      <span className="text-muted-foreground text-sm">{t('statistics.subscriptionsDuringPeriod', { defaultValue: 'Updates During Period' })}</span>
      {isLoading ? (
        <div className="flex justify-center">
          <Skeleton className="h-5 w-24" />
        </div>
      ) : (
        <span dir="ltr" className="text-foreground flex items-center justify-center gap-2 text-lg">
          <Users className="text-muted-foreground h-4 w-4" />
          {periodTotal != null ? numberWithCommas(periodTotal) : <span className="text-muted-foreground">—</span>}
        </span>
      )}
    </div>
  )
}

function UpdatesDistributionPlot({ dataset, summaries }: Pick<UpdatesModel, 'dataset' | 'summaries'>) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const { chartConfig, segments } = dataset
  const { pieChartData, piePaddingAngle, pieStrokeWidth, total } = summaries
  return (
    <div className="flex flex-col items-center gap-6 lg:flex-row">
      <div className="w-full lg:w-1/2">
        <ChartContainer
          config={chartConfig}
          className="mx-auto h-[220px] max-h-[320px] w-[220px] max-w-[320px] sm:h-[280px] sm:w-[280px] lg:h-[320px] lg:w-[320px] [&_.recharts-text]:fill-transparent"
        >
          <PieChart>
            <ChartTooltip content={<PieTooltip />} />
            <Pie data={pieChartData} dataKey="updates" nameKey="agent" innerRadius="55%" outerRadius="95%" paddingAngle={piePaddingAngle} strokeWidth={pieStrokeWidth} isAnimationActive>
              {pieChartData.map(segment => (
                <Cell key={segment.segmentKey} fill={segment.fill} />
              ))}
            </Pie>
          </PieChart>
        </ChartContainer>
      </div>
      <div className={`flex w-full flex-1 flex-col gap-4 lg:w-1/2 ${dir === 'rtl' ? 'items-end' : 'items-start'}`}>
        <div className="border-border/60 bg-muted/30 w-full max-w-xs rounded-lg border p-4">
          <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{t('statistics.totalSubscriptions')}</p>
          <p dir="ltr" className="text-foreground mt-2 text-3xl font-semibold">
            {numberWithCommas(total)}
          </p>
        </div>
        <div className="max-h-64 w-full overflow-y-auto">
          <ul className="w-full space-y-3">
            {segments.map(segment => (
              <li key={segment.key} className={`border-border/40 flex max-w-full items-center justify-between gap-4 rounded-md border px-3 py-2 ${dir === 'rtl' ? 'flex-row-reverse' : ''}`}>
                <div className={`flex items-center gap-2 overflow-hidden ${dir === 'rtl' ? 'flex-row-reverse' : ''}`}>
                  <span className="h-3 w-3 rounded-full" style={{ backgroundColor: segment.color }} />
                  <span className="text-foreground flex-1 truncate text-sm font-medium">{segment.name}</span>
                </div>
                <div className={`text-foreground flex items-baseline gap-3 text-sm font-semibold ${dir === 'rtl' ? 'flex-row-reverse' : ''}`}>
                  <span dir="ltr" className="font-mono">
                    {numberWithCommas(segment.count)}
                  </span>
                  <span className="text-muted-foreground text-xs font-normal">{formatPercentage(segment.percentage)}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

const timelineXAxis = { direction: 'ltr', dataKey: 'time', tickLine: false, tickMargin: 10, axisLine: false, minTickGap: 28 }
const timelineYAxis = {
  direction: 'ltr', tickLine: false, axisLine: false, allowDecimals: false,
  tick: { fill: 'hsl(var(--muted-foreground))', fontSize: 9, fontWeight: 500 }, width: 32, tickMargin: 2,
}

function ChartSeriesLegend({ series }: { series: AgentSeries[] }) {
  return (
    <div className="overflow-x-auto pt-3">
      <div className="flex min-w-max items-center justify-center gap-4">
        {series.map(item => (
          <div dir="ltr" key={item.key} className="flex items-center gap-1.5">
            <div className="h-2 w-2 shrink-0 rounded-[2px]" style={{ backgroundColor: item.color }} />
            <span className="text-xs whitespace-nowrap">{item.label}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function UpdatesTimelinePlot({ dataset, timeline, details }: Pick<UpdatesModel, 'dataset' | 'timeline' | 'details'>) {
  const chartViewType = useChartViewType()
  const { chartConfig, timeSeriesData, series, seriesByKey, activePeriod } = dataset
  const { xAxisInterval, areaCurveType, brushWindow, isAnimationActive, useAccessibilityLayer, usePerBarRadius } = timeline
  const { handleChartPointClick } = details
  return (
    <div className="mx-auto w-full">
      <DenseChartAreaHint pointCount={timeSeriesData.length} />
      <ChartContainer dir="ltr" config={chartConfig} className="h-[200px] w-full sm:h-[320px] lg:h-[400px]">
        {chartViewType === 'area' ? (
          <AreaChart {...(useAccessibilityLayer ? { accessibilityLayer: true } : {})} data={timeSeriesData} margin={{ top: 5, right: 10, left: 10, bottom: 5 }} onClick={handleChartPointClick}>
            <defs>
              {series.map(item => (
                <linearGradient key={item.key} id={`sub-update-area-gradient-${item.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={item.color} stopOpacity={0.45} />
                  <stop offset="100%" stopColor={item.color} stopOpacity={0.05} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid direction="ltr" vertical={false} />
            <XAxis {...timelineXAxis} interval={xAxisInterval} />
            <YAxis {...timelineYAxis} domain={[0, 'auto']} />
            <ChartTooltip cursor={false} content={props => <SeriesTooltip {...(props as TooltipProps<number, string>)} period={activePeriod} seriesByKey={seriesByKey} />} />
            {series.map(item => (
              <Area
                key={item.key}
                type={areaCurveType}
                dataKey={item.key}
                stackId="a"
                fill={`url(#sub-update-area-gradient-${item.key})`}
                stroke={item.color}
                strokeWidth={1.5}
                dot={false}
                activeDot={false}
                isAnimationActive={isAnimationActive}
                cursor="pointer"
              />
            ))}
            {brushWindow && <ChartBrush startIndex={brushWindow.startIndex} endIndex={brushWindow.endIndex} />}
          </AreaChart>
        ) : (
          <BarChart {...(useAccessibilityLayer ? { accessibilityLayer: true } : {})} data={timeSeriesData} margin={{ top: 5, right: 10, left: 10, bottom: 5 }} onClick={handleChartPointClick}>
            <CartesianGrid direction="ltr" vertical={false} />
            <XAxis {...timelineXAxis} interval={xAxisInterval} />
            <YAxis {...timelineYAxis} />
            <ChartTooltip cursor={false} content={props => <SeriesTooltip {...(props as TooltipProps<number, string>)} period={activePeriod} seriesByKey={seriesByKey} />} />
            {series.map(item => (
              <Bar key={item.key} dataKey={item.key} stackId="a" fill={item.color} radius={SQUARE_RADIUS} cursor="pointer" isAnimationActive={isAnimationActive}>
                {usePerBarRadius &&
                  timeSeriesData.map(row => (
                    <Cell key={`${item.key}-${row._period_start}`} {...getCellRadiusProps(getStackedBarRadius(row, item.key, series))} />
                  ))}
              </Bar>
            ))}
            {brushWindow && <ChartBrush startIndex={brushWindow.startIndex} endIndex={brushWindow.endIndex} />}
          </BarChart>
        )}
      </ChartContainer>
      <ChartSeriesLegend series={series} />
    </div>
  )
}

function UpdateChartBody({ model }: { model: UpdatesModel }) {
  const { t } = useTranslation()
  const isPie = model.view.chartView === 'pie'
  if (model.isLoading) return isPie ? <LoadingState /> : (
    <div className="flex max-h-[400px] min-h-[200px] w-full items-center justify-center">
      <Skeleton className="h-[300px] w-full" />
    </div>
  )
  if (model.error) return <EmptyState type="error" className="max-h-[400px] min-h-[200px]" />
  if (isPie ? !model.summaries.hasPieData : !model.summaries.hasBarData) {
    return <EmptyState type="no-data" title={t('statistics.noDataInRange')}
      description={t('statistics.noDataInRangeDescription')} className="max-h-[400px] min-h-[200px]" />
  }
  return isPie
    ? <UpdatesDistributionPlot dataset={model.dataset} summaries={model.summaries} />
    : <UpdatesTimelinePlot dataset={model.dataset} timeline={model.timeline} details={model.details} />
}

function LeadingSubscriptionClient({ leadingSegment }: { leadingSegment: SegmentWithColor }) {
  const { t } = useTranslation()
  return (
    <CardFooter className="flex-col gap-1.5 pt-4">
      <div className="border-primary/20 from-primary/10 via-primary/5 flex items-center gap-2 rounded-lg border bg-gradient-to-r to-transparent px-3 py-2 text-xs">
        <div className="text-primary flex items-center gap-1.5 font-semibold">
          <TrendingUp className="h-3.5 w-3.5" />
          <span>
            {t('statistics.leadingClientMessage', {
              client: leadingSegment.name,
              percentage: leadingSegment.percentage > 0 && leadingSegment.percentage < 0.1 ? '<0.1' : leadingSegment.percentage.toFixed(1),
            })}
          </span>
        </div>
        <div className="border-primary/30 ml-auto h-2.5 w-2.5 rounded-full border-2 shadow-sm" style={{ backgroundColor: leadingSegment.color }} />
      </div>
    </CardFooter>
  )
}

function SubscriptionUpdatePieChart(props: SubscriptionUpdatePieChartProps) {
  const model = useSubscriptionUpdateChart(props)
  const { dataset, summaries, details, view, range, isLoading } = model
  return <>
    <Card>
      <CardHeader className="flex flex-col items-stretch space-y-0 border-b p-0 xl:flex-row">
        <UpdateChartControls view={view} range={range} />
        <UpdatePeriodTotal isLoading={isLoading} periodTotal={summaries.periodTotal} />
      </CardHeader>
      <CardContent className="pt-4 sm:pt-8"><UpdateChartBody model={model} /></CardContent>
      {view.chartView === 'pie' && summaries.leadingSegment && summaries.hasPieData &&
        <LeadingSubscriptionClient leadingSegment={summaries.leadingSegment} />}
    </Card>
    <SubscriptionUpdateStatsModal
      open={details.modalOpen}
      onClose={() => details.setModalOpen(false)}
      data={details.selectedData}
      period={dataset.activePeriod}
      series={dataset.series}
      allChartData={dataset.timeSeriesData}
      currentIndex={details.currentDataIndex}
      onNavigate={details.handleModalNavigate}
    />
  </>
}

function LoadingState() {
  return (
    <div className="flex flex-col items-center gap-6 lg:flex-row">
      <div className="flex w-full items-center justify-center lg:w-1/2">
        <Skeleton className="h-[220px] w-[220px] rounded-full sm:h-[260px] sm:w-[260px]" />
      </div>
      <div className="flex w-full flex-1 flex-col gap-4">
        <Skeleton className="h-16 w-full max-w-xs rounded-lg" />
        <Skeleton className="h-10 w-full max-w-xs rounded-lg" />
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Skeleton className="h-3 w-3 rounded-full" />
                <Skeleton className="h-4 w-24" />
              </div>
              <Skeleton className="h-4 w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default SubscriptionUpdatePieChart
