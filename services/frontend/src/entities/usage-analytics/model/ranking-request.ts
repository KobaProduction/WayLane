import type { TrafficDirection, TrafficGroupBy, TrafficPeriod } from './traffic-ranking-types'
import { firstObservation, HOUR_MS as HOUR, localInput, localMidnight, setReportZone } from './report-time'

const DAY = HOUR * 24
export const RANKING_PAGE_SIZE = 25
export const RANKING_MAX_EXCLUDED = 200
export type RankingExclusions = { node: string[]; subscription: string[] }
export type RankingFilters = { peer?: { id: string; label: string }; group: TrafficGroupBy; metric: TrafficDirection; span: string; start: string; end: string; period: TrafficPeriod; status: string; nodeId: string; subscriptionId: string; include: boolean }
export const oppositeTrafficGroup = (value: TrafficGroupBy): TrafficGroupBy => value === 'node' ? 'subscription' : 'node'
const observationEnd = (ms: number) => Math.floor(ms / HOUR) * HOUR + HOUR

export function initialRankingFilters(now: number, subscription = ''): RankingFilters {
  const end = observationEnd(now)
  const focused = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subscription)
  return { group: focused ? 'node' : 'subscription', metric: 'total_bytes', span: '7', start: localInput(end - 168 * HOUR),
    end: localInput(end), period: 'day', status: '', nodeId: '', subscriptionId: focused ? subscription : '', include: focused }
}

function customWindow(filters: RankingFilters, latest: number) {
  const values = [filters.start, filters.end]
  if (!values.every(x => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(x))) return null
  const [start, end] = values.map(value => Date.parse(value))
  if (!Number.isFinite(start + end) || start >= end || end > latest || end - start > 366 * 24 * HOUR) return null
  if (localInput(start) !== filters.start || localInput(end) !== filters.end) return null
  const from = firstObservation(start), to = firstObservation(end)
  if (from >= to || (from !== start && !filters.start.endsWith(':00'))) return null
  if (to !== end && !filters.end.endsWith(':00')) return null
  return [new Date(from).toISOString(), new Date(to).toISOString()]
}

function presetStart(span: string, now: number, end: number) {
  if (span === 'today') return firstObservation(localMidnight(now))
  const days = Number(span)
  return [1, 7, 30, 90].includes(days) ? end - days * DAY : null
}

export function firstPendingObservation(span: string, now: number) {
  if (span !== 'today') return null
  const first = firstObservation(localMidnight(now))
  return first > now ? first : null
}

function addWindow(query: URLSearchParams, filters: RankingFilters, now: number) {
  if (filters.span === 'all') { query.set('all_time', 'true'); return true }
  const end = observationEnd(now)
  const start = presetStart(filters.span, now, end)
  if (start !== null && start >= end) return false
  const values = filters.span === 'custom' ? customWindow(filters, end) : start === null ? null :
    [new Date(start).toISOString(), new Date(end).toISOString()]
  if (!values) return false
  query.set('start', values[0]); query.set('end', values[1]); return true
}

function addExclusions(query: URLSearchParams, hidden: RankingExclusions) {
  if (hidden.subscription.length) query.set('exclude_subscription_uuids', hidden.subscription.join(','))
  if (hidden.node.length) query.set('exclude_node_uuids', hidden.node.join(','))
}

export function rankingQuery(filters: RankingFilters, hidden: RankingExclusions, offset: number, now: number, parent?: string) {
  const group = parent ? oppositeTrafficGroup(filters.group) : filters.group
  const query = new URLSearchParams({ group_by: group, sort: filters.metric, period: filters.period, limit: String(RANKING_PAGE_SIZE), offset: String(offset) })
  if (!addWindow(query, filters, now)) return null
  setReportZone(query)
  if (filters.nodeId) query.set('node_uuid', filters.nodeId)
  if (filters.subscriptionId) query.set('subscription_uuid', filters.subscriptionId)
  if (parent) query.set(filters.group + '_uuid', parent)
  if (filters.peer) query.set('peer_id', filters.peer.id)
  if (filters.status) query.set('status', filters.status)
  if (!filters.include) addExclusions(query, hidden)
  return query.toString()
}
