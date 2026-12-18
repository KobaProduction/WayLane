import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { hasPermission, isOwner, useAdmin } from '@/entities/administrator'
import { getErrorStatus } from '@/shared/lib/error-utils'
import { archiveAnalyticsApi, analyticsRange, DAY_MS, type ArchiveCatalog, type ArchiveHistory, type ArchiveMatrix } from '@/entities/usage-analytics'
import { nodeTelemetryQueryKey, readNodeTelemetry } from '@/entities/node'
import { asDate, loadSettings, palette, type Direction } from './analytics-view'
import { EMPTY_SERIES, fetchAnalyticsTab, isArchiveTab } from './analytics-requests'

const noCatalog: ArchiveCatalog = { nodes: [], subscriptions: [], catalog_truncated: false }
const noHistory: ArchiveHistory = { rows: [], truncated: false, direction_available: true, source: 'node_usages' }
const noMatrix: ArchiveMatrix = { rows: [], truncated: false, direction_available: false }

function useArchiveDates() {
  const [span, setSpan] = useState('30')
  const [from, setFrom] = useState(() => asDate(new Date(Date.now() - 29 * DAY_MS)))
  const [to, setTo] = useState(() => asDate(new Date()))
  const [period, setPeriod] = useState<'hour' | 'day'>('day')
  return { span, setSpan, from, setFrom, to, setTo, period, setPeriod }
}

function useStatisticsFilters(canReadArchive: boolean) {
  const dates = useArchiveDates()
  const [selectedTab, selectTab] = useState('live-usage')
  const tab = canReadArchive ? selectedTab : 'telemetry'
  const [subscriptionUuid, setSubscriptionUuid] = useState('')
  const [nodeId, setNodeId] = useState('')
  const [status, setStatus] = useState('')
  const [orientation, setOrientation] = useState<'node' | 'subscription'>('node')
  const [metric, setMetric] = useState<Direction>('total')
  const [chosenNodes, setChosenNodes] = useState<number[] | null>(null)
  const setTab = (next: string) => {
    if (next !== 'subscriptions' && dates.span === 'all') dates.setSpan('30')
    selectTab(next)
  }
  return {
    tab, setTab, ...dates,
    subscriptionUuid, setSubscriptionUuid, nodeId, setNodeId, status, setStatus,
    orientation, setOrientation, metric, setMetric, chosenNodes, setChosenNodes,
  }
}

function analyticsColor(id: number | string, colors: ReturnType<typeof loadSettings>['colors']) {
  const seed = typeof id === 'number' ? id : Array.from(id).reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 0)
  return colors[String(id)] || palette[seed % palette.length]
}

function useAnalyticsPreferences() {
  const [showExcluded, setShowExcluded] = useState(false)
  const [settings, setSettings] = useState(loadSettings)
  const colorOf = useCallback((id: number | string) => analyticsColor(id, settings.colors), [settings.colors])
  useEffect(() => {
    try { localStorage.setItem('waylane:analytics-view', JSON.stringify(settings)) } catch { /* Optional storage. */ }
  }, [settings])
  const toggleNodeExclusion = (id: number, include: boolean) => {
    setSettings(prev => ({ ...prev, excludedNodes: include ? prev.excludedNodes.filter(value => value !== id) : [...prev.excludedNodes, id] }))
  }
  const toggleSubscriptionExclusion = (id: string, include: boolean) => {
    setSettings(prev => ({ ...prev, excludedSubscriptions: include ? prev.excludedSubscriptions.filter(value => value !== id) : [...prev.excludedSubscriptions, id] }))
  }
  return { settings, setSettings, showExcluded, setShowExcluded, colorOf, toggleNodeExclusion, toggleSubscriptionExclusion }
}

function useAnalyticsRequest(filters: ReturnType<typeof useStatisticsFilters>, prefs: ReturnType<typeof useAnalyticsPreferences>) {
  const { tab, span, from, to, period, subscriptionUuid, nodeId, status, chosenNodes } = filters
  const [requestedAt, setRequestedAt] = useState(Date.now)
  const range = useMemo(() => analyticsRange(span, from, to, requestedAt), [span, from, to, requestedAt])
  const excludedNodeKey = prefs.showExcluded ? '' : prefs.settings.excludedNodes.join(',')
  const excludedSubscriptionKey = prefs.showExcluded ? '' : prefs.settings.excludedSubscriptions.join(',')
  return {
    validRange: range !== null,
    request: { tab, range: range ?? new URLSearchParams(), span, period, subscriptionUuid, nodeId, status,
      chosenNodeKey: chosenNodes?.join(',') ?? null, excludedNodeKey, excludedSubscriptionKey },
    refreshWindow: () => setRequestedAt(Date.now()),
  }
}

function serviceError(error: unknown, fallback: string) {
  const status = getErrorStatus(error)
  if (status === 401) return 'Сеанс завершён. Войдите снова.'
  if (status === 403) return 'Сервер отказал в доступе к этому разделу.'
  return fallback
}

function useArchiveQueries(canRead: boolean, source: ReturnType<typeof useAnalyticsRequest>) {
  const { request, validRange, refreshWindow } = source
  const archived = isArchiveTab(request.tab)
  const report = useQuery({
    queryKey: ['archive-statistics', { ...request, range: request.range.toString() }],
    enabled: canRead && archived && validRange && (request.tab !== 'nodes' || request.chosenNodeKey !== ''),
    queryFn: ({ signal }) => fetchAnalyticsTab(request, signal),
  })
  const catalog = useQuery({
    queryKey: ['archive-statistics-catalog'], enabled: canRead && ['nodes', 'subscriptions', 'filters'].includes(request.tab),
    queryFn: ({ signal }) => archiveAnalyticsApi.catalog(signal),
  })
  const refreshing = () => {
    if (request.span === 'all' || request.span === 'custom') void report.refetch()
    else refreshWindow()
  }
  return { report, catalog, refresh: refreshing }
}

function useNodeTelemetry(canRead: boolean, tab: string) {
  const telemetry = useQuery({
    queryKey: nodeTelemetryQueryKey,
    enabled: canRead && tab === 'telemetry',
    queryFn: ({ signal }) => readNodeTelemetry(signal),
  })
  const error = telemetry.isError ? serviceError(telemetry.error, 'Не удалось получить состояние нод.') : ''
  return { telemetry, telemetryError: error }
}

function matrixGroups(rows: ArchiveMatrix['rows'], orientation: 'node' | 'subscription') {
  const grouped = new Map<string, { id: string; name: string; total: number; details: { id: string; name: string; total: number }[] }>()
  for (const row of rows) {
    const perNode = orientation === 'node'
    const parent = perNode ? String(row.node_id) : row.subscription_uuid
    const parentName = perNode ? row.node_name : row.subscription_uuid
    const childName = perNode ? row.subscription_uuid : row.node_name
    const childId = perNode ? row.subscription_uuid : String(row.node_id)
    const group = grouped.get(parent) || { id: parent, name: parentName, total: 0, details: [] }
    group.total += row.total_bytes
    group.details.push({ id: childId, name: childName, total: row.total_bytes })
    grouped.set(parent, group)
  }
  return Array.from(grouped.values()).sort((a, b) => b.total - a.total)
}

export function useStatisticsModel() {
  const { admin } = useAdmin()
  const canReadArchive = isOwner(admin)
  const canReadTelemetry = hasPermission(admin, 'nodes', 'stats')
  const filters = useStatisticsFilters(canReadArchive)
  const prefs = useAnalyticsPreferences()
  const request = useAnalyticsRequest(filters, prefs)
  const archive = useArchiveQueries(canReadArchive, request)
  const { report, catalog, refresh } = archive
  const telemetry = useNodeTelemetry(canReadTelemetry, filters.tab)
  const data = report.data
  const matrix = data?.matrix ?? noMatrix
  const groups = useMemo(() => matrixGroups(matrix.rows, filters.orientation), [matrix.rows, filters.orientation])
  const error = report.isError ? serviceError(report.error, 'Не удалось загрузить архивную статистику.') : ''
  const catalogError = catalog.isError ? serviceError(catalog.error, 'Не удалось загрузить справочник архивных нод и подписок.') : ''
  return { canReadArchive, canReadTelemetry, ...filters, ...prefs, ...telemetry, matrix, groups, refresh, error, catalogError,
    validRange: request.validRange, loading: report.isFetching, ready: report.isSuccess,
    catalog: catalog.data ?? noCatalog, catalogReady: catalog.isSuccess,
    history: data?.history ?? noHistory, devices: data?.devices ?? null, trafficSeries: data?.trafficSeries ?? EMPTY_SERIES }
}
