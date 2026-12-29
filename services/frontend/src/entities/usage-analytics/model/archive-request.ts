import { localInput, localMidnight, setReportZone } from './report-time'

export interface ArchiveDatasetRequest {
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

export const DAY_MS = 86400000

function localDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return Number.NaN
  const time = Date.parse(value + 'T00:00:00')
  return Number.isFinite(time) && localInput(time).slice(0, 10) === value ? time : Number.NaN
}

export function analyticsRange(span: string, from: string, to: string, now = Date.now()) {
  if (span === 'all') return new URLSearchParams()
  const end = span === 'custom' ? localMidnight(localDate(to), 1) : now
  const start = span === 'custom' ? localDate(from) : end - Number(span) * DAY_MS
  const valid = Number.isFinite(start + end) && end > start && end - start <= 366 * DAY_MS && end <= now + DAY_MS
  if (!valid) return null
  return new URLSearchParams({ start: new Date(start).toISOString(), end: new Date(end).toISOString() })
}

export function matrixQuery(params: ArchiveDatasetRequest) {
  const query = new URLSearchParams(params.range)
  if (params.span === 'all') query.set('all_time', 'true')
  if (params.nodeId) query.set('node_id', params.nodeId)
  if (params.subscriptionUuid) query.set('subscription_uuid', params.subscriptionUuid)
  if (params.status) query.set('status', params.status)
  setExclusionFilters(query, params)
  return query
}

function setExclusionFilters(query: URLSearchParams, { excludedNodeKey, excludedSubscriptionKey }: ArchiveDatasetRequest) {
  if (excludedNodeKey) query.set('exclude_node_ids', excludedNodeKey)
  if (excludedSubscriptionKey) query.set('exclude_subscription_uuids', excludedSubscriptionKey)
}

export function boundedHistoryRange(query: URLSearchParams, span: string, period: ArchiveDatasetRequest['period']) {
  if (span === 'all') return null
  query.set('period', period)
  setReportZone(query)
  return query
}

export function historyQuery(params: ArchiveDatasetRequest) {
  if (params.chosenNodeKey === '') return null
  const query = boundedHistoryRange(new URLSearchParams(params.range), params.span, params.period)
  if (!query) return null
  if (params.chosenNodeKey !== null) query.set('node_ids', params.chosenNodeKey)
  setExclusionFilters(query, params)
  return query
}
