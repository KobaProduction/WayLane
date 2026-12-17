import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAdmin } from '@/entities/administrator'
import { analyticsApi, type AutonomousHours, type AutonomousSummary, type Catalog, type Devices, type History, type Matrix, type TrafficSeries } from '../api/analytics'
import { asDate, loadSettings, palette, type Direction } from './analytics-view'
import { analyticsRange, DAY_MS, EMPTY_SERIES, fetchAnalyticsTab } from './analytics-requests'

const errText = (error: unknown) => error instanceof Error ? error.message : 'Ошибка загрузки'

function useStatisticsFilters() {
  const [tab, setTab] = useState('overview')
  const [span, setSpan] = useState('30')
  const [from, setFrom] = useState(asDate(new Date(Date.now() - 30 * DAY_MS)))
  const [to, setTo] = useState(asDate(new Date()))
  const [period, setPeriod] = useState<'hour' | 'day'>('day')
  const [subscriptionUuid, setSubscriptionUuid] = useState('')
  const [nodeId, setNodeId] = useState('')
  const [status, setStatus] = useState('')
  const [orientation, setOrientation] = useState<'node' | 'subscription'>('node')
  const [metric, setMetric] = useState<Direction>('total')
  const [chosenNodes, setChosenNodes] = useState<number[]>([])
  return {
    tab, setTab, span, setSpan, from, setFrom, to, setTo, period, setPeriod,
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
  useEffect(() => { localStorage.setItem('waylane:analytics-view', JSON.stringify(settings)) }, [settings])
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
  const range = useMemo(() => analyticsRange(span, from, to), [span, from, to])
  const excludedNodeKey = prefs.showExcluded ? '' : prefs.settings.excludedNodes.join(',')
  const excludedSubscriptionKey = prefs.showExcluded ? '' : prefs.settings.excludedSubscriptions.join(',')
  const chosenNodeKey = chosenNodes.join(',')
  return useMemo(() => ({
    tab, range, span, period, subscriptionUuid, nodeId, status, chosenNodeKey, excludedNodeKey, excludedSubscriptionKey,
  }), [tab, range, span, period, subscriptionUuid, nodeId, status, chosenNodeKey, excludedNodeKey, excludedSubscriptionKey])
}

function useAnalyticsResults() {
  const [matrix, setMatrix] = useState<Matrix>({ rows: [], truncated: false, direction_available: false })
  const [trafficSeries, setTrafficSeries] = useState<TrafficSeries>(EMPTY_SERIES)
  const [history, setHistory] = useState<History>({ rows: [], truncated: false, direction_available: true, source: 'node_usages' })
  const [devices, setDevices] = useState<Devices | null>(null)
  const update = useMemo(() => ({ setMatrix, setTrafficSeries, setHistory, setDevices }), [])
  return { matrix, trafficSeries, history, devices, update }
}

function useAnalyticsRefresh(canRead: boolean, request: ReturnType<typeof useAnalyticsRequest>, update: ReturnType<typeof useAnalyticsResults>['update']) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    if (!canRead) return
    setLoading(true)
    setError('')
    try { await fetchAnalyticsTab(request, update) }
    catch (error) { setError(errText(error)) }
    finally { setLoading(false) }
  }, [canRead, request, update])
  useEffect(() => { void refresh() }, [refresh])
  return { refresh, loading, error, setError }
}

function useAnalyticsCatalog(canRead: boolean, setError: (message: string) => void) {
  const [catalog, setCatalog] = useState<Catalog>({ nodes: [], subscriptions: [], catalog_truncated: false })
  useEffect(() => {
    if (!canRead) return
    void analyticsApi.catalog().then(setCatalog).catch(error => setError(errText(error)))
  }, [canRead, setError])
  return catalog
}

function useAutonomousAnalytics(canRead: boolean, tab: string) {
  const [autonomous, setAutonomous] = useState<AutonomousSummary | null>(null)
  const [autonomousHours, setAutonomousHours] = useState<AutonomousHours | null>(null)
  const refreshAutonomous = useCallback(async () => {
    if (!canRead || !['overview', 'nodes'].includes(tab)) return
    try {
      const [summary, hours] = await Promise.all([analyticsApi.autonomousSummary(), analyticsApi.autonomousHours()])
      setAutonomous(summary)
      setAutonomousHours(hours)
    } catch { setAutonomous(null); setAutonomousHours(null) }
  }, [canRead, tab])
  useEffect(() => { void refreshAutonomous() }, [refreshAutonomous])
  return { autonomous, autonomousHours, autonomousNodes: autonomous?.nodes ?? [], refreshAutonomous }
}

function matrixGroups(rows: Matrix['rows'], orientation: 'node' | 'subscription') {
  const grouped = new Map<string, { name: string; total: number; details: { name: string; total: number }[] }>()
  for (const row of rows) {
    const perNode = orientation === 'node'
    const parent = perNode ? String(row.node_id) : row.subscription_uuid
    const parentName = perNode ? row.node_name : row.subscription_uuid
    const childName = perNode ? row.subscription_uuid : row.node_name
    const group = grouped.get(parent) || { name: parentName, total: 0, details: [] }
    group.total += row.total_bytes
    group.details.push({ name: childName, total: row.total_bytes })
    grouped.set(parent, group)
  }
  return Array.from(grouped.values()).sort((a, b) => b.total - a.total)
}

export function useStatisticsModel() {
  const { admin } = useAdmin()
  const canRead = admin?.role?.is_owner === true
  const filters = useStatisticsFilters()
  const prefs = useAnalyticsPreferences()
  const request = useAnalyticsRequest(filters, prefs)
  const result = useAnalyticsResults()
  const refresh = useAnalyticsRefresh(canRead, request, result.update)
  const catalog = useAnalyticsCatalog(canRead, refresh.setError)
  const autonomous = useAutonomousAnalytics(canRead, filters.tab)
  const groups = useMemo(() => matrixGroups(result.matrix.rows, filters.orientation), [result.matrix.rows, filters.orientation])
  return { canRead, ...filters, ...prefs, ...result, ...refresh, ...autonomous, catalog, groups }
}
