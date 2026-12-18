import { analyticsApi, type Devices, type History, type Matrix, type TrafficSeries } from '../api/analytics'

export const DAY_MS = 86400000
export const EMPTY_SERIES: TrafficSeries = { rows: [], series: [], truncated: false }
export type ArchiveTab = 'subscriptions' | 'nodes' | 'devices'

export interface AnalyticsRequest {
  tab: string
  range: URLSearchParams
  span: string
  period: 'hour' | 'day'
  nodeId: string
  subscriptionUuid: string
  status: string
  chosenNodeKey: string | null
  excludedNodeKey: string
  excludedSubscriptionKey: string
}

type AnalyticsResult = { matrix?: Matrix; trafficSeries?: TrafficSeries; history?: History; devices?: Devices }

function utcDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return Number.NaN
  const time = Date.parse(value + 'T00:00:00.000Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : Number.NaN
}

export function analyticsRange(span: string, from: string, to: string, now = Date.now()) {
  if (span === 'all') return new URLSearchParams()
  const end = span === 'custom' ? utcDate(to) + DAY_MS : now
  const start = span === 'custom' ? utcDate(from) : end - Number(span) * DAY_MS
  const valid = Number.isFinite(start + end) && end > start && end - start <= 366 * DAY_MS && end <= now + DAY_MS
  if (!valid) return null
  return new URLSearchParams({ start: new Date(start).toISOString(), end: new Date(end).toISOString() })
}

export function isArchiveTab(tab: string): tab is ArchiveTab {
  return tab === 'nodes' || tab === 'subscriptions' || tab === 'devices'
}

export function matrixQuery(params: AnalyticsRequest) {
  const query = new URLSearchParams(params.range)
  if (params.span === 'all') query.set('all_time', 'true')
  if (params.nodeId) query.set('node_id', params.nodeId)
  if (params.subscriptionUuid) query.set('subscription_uuid', params.subscriptionUuid)
  if (params.status) query.set('status', params.status)
  setExclusionFilters(query, params)
  return query
}

function setExclusionFilters(query: URLSearchParams, { excludedNodeKey, excludedSubscriptionKey }: AnalyticsRequest) {
  if (excludedNodeKey) query.set('exclude_node_ids', excludedNodeKey)
  if (excludedSubscriptionKey) query.set('exclude_subscription_uuids', excludedSubscriptionKey)
}

export function boundedHistoryRange(query: URLSearchParams, span: string, period: AnalyticsRequest['period']) {
  if (span === 'all') return null
  query.set('period', period)
  return query
}

async function fetchTrafficMatrix(params: AnalyticsRequest, signal: AbortSignal): Promise<AnalyticsResult> {
  const query = matrixQuery(params)
  const series = boundedHistoryRange(new URLSearchParams(query), params.span, params.period)
  const focused = Boolean(params.nodeId) !== Boolean(params.subscriptionUuid)
  const [matrix, trafficSeries] = await Promise.all([
    analyticsApi.matrix(query, signal),
    series && focused ? analyticsApi.series(series, signal) : Promise.resolve(EMPTY_SERIES),
  ])
  return { matrix, trafficSeries }
}

export function historyQuery(params: AnalyticsRequest) {
  if (params.chosenNodeKey === '') return null
  const query = boundedHistoryRange(new URLSearchParams(params.range), params.span, params.period)
  if (!query) return null
  if (params.chosenNodeKey !== null) query.set('node_ids', params.chosenNodeKey)
  setExclusionFilters(query, params)
  return query
}

async function fetchHistory(params: AnalyticsRequest, signal: AbortSignal): Promise<AnalyticsResult> {
  const query = historyQuery(params)
  return query ? { history: await analyticsApi.history(query, signal) } : {}
}

export async function fetchAnalyticsTab(params: AnalyticsRequest, signal: AbortSignal): Promise<AnalyticsResult> {
  if (params.tab === 'devices') return { devices: await analyticsApi.devices(params.range, signal) }
  if (params.tab === 'subscriptions') return fetchTrafficMatrix(params, signal)
  if (params.tab === 'nodes') return fetchHistory(params, signal)
  return {}
}
