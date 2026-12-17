import { analyticsApi, type Devices, type History, type Matrix, type TrafficSeries } from '../api/analytics'

export const DAY_MS = 86400000
export const EMPTY_SERIES: TrafficSeries = { rows: [], series: [], truncated: false }

export interface AnalyticsRequest {
  tab: string
  range: URLSearchParams
  span: string
  period: 'hour' | 'day'
  nodeId: string
  subscriptionUuid: string
  status: string
  chosenNodeKey: string
  excludedNodeKey: string
  excludedSubscriptionKey: string
}

interface AnalyticsResults {
  setDevices: (value: Devices) => void
  setMatrix: (value: Matrix) => void
  setTrafficSeries: (value: TrafficSeries) => void
  setHistory: (value: History) => void
}

export function analyticsRange(span: string, from: string, to: string) {
  const range = new URLSearchParams()
  if (span !== 'all') {
    const end = span === 'custom' ? new Date(to + 'T23:59:59Z') : new Date()
    const start = span === 'custom' ? new Date(from + 'T00:00:00Z') : new Date(end.getTime() - Number(span) * DAY_MS)
    range.set('start', start.toISOString())
    range.set('end', end.toISOString())
  }
  return range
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
  query.delete('all_time')
  if (span === 'all') {
    query.set('start', new Date(Date.now() - 90 * DAY_MS).toISOString())
    query.set('end', new Date().toISOString())
  }
  query.set('period', period)
  return query
}

async function fetchTrafficMatrix(params: AnalyticsRequest, state: AnalyticsResults) {
  const query = matrixQuery(params)
  state.setMatrix(await analyticsApi.matrix(query))
  if (params.nodeId || params.subscriptionUuid) {
    const series = boundedHistoryRange(new URLSearchParams(query), params.span, params.period)
    state.setTrafficSeries(await analyticsApi.series(series))
  } else {
    state.setTrafficSeries(EMPTY_SERIES)
  }
}

async function fetchHistory(params: AnalyticsRequest, state: AnalyticsResults) {
  const query = boundedHistoryRange(new URLSearchParams(params.range), params.span, params.period)
  if (params.chosenNodeKey) query.set('node_ids', params.chosenNodeKey)
  setExclusionFilters(query, params)
  state.setHistory(await analyticsApi.history(query))
}

export async function fetchAnalyticsTab(params: AnalyticsRequest, state: AnalyticsResults) {
  if (params.tab === 'devices') state.setDevices(await analyticsApi.devices(params.range))
  else if (params.tab === 'subscriptions') await fetchTrafficMatrix(params, state)
  else if (params.tab === 'overview' || params.tab === 'nodes') await fetchHistory(params, state)
}
