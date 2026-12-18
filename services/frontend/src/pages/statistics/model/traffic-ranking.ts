import type { Bucket, Direction, GroupBy, Period } from '../api/traffic-ranking'

const HOUR = 3600000
const DAY = HOUR * 24
export const PAGE_SIZE = 25
export const MAX_EXCLUDED = 200
export const metricLabels: Record<Direction, string> = { total_bytes: 'Всего', upload: 'Отправлено', download: 'Получено' }
export type Exclusions = { node: string[]; subscription: string[] }
export const noExclusions = (): Exclusions => ({ node: [], subscription: [] })
export type Filters = { group: GroupBy; metric: Direction; span: string; start: string; end: string; period: Period; status: string; nodeId: string; subscriptionId: string; include: boolean }
export const opposite = (value: GroupBy): GroupBy => value === 'node' ? 'subscription' : 'node'
export const subscriptionStates: Record<string, string> = {
  active: 'Активна', disabled: 'Отключена', on_hold: 'В ожидании', limited: 'Лимит исчерпан', expired: 'Истекла',
}
export const utcDayStart = (ms: number) => Math.floor(ms / DAY) * DAY
const observationEnd = (ms: number) => Math.floor(ms / HOUR) * HOUR + HOUR
export const utcInput = (ms: number) => new Date(ms).toISOString().slice(0, 13) + ':00'

export function initialFilters(now: number): Filters {
  const end = observationEnd(now)
  return { group: 'subscription', metric: 'total_bytes', span: '7', start: utcInput(end - 168 * HOUR),
    end: utcInput(end), period: 'day', status: '', nodeId: '', subscriptionId: '', include: false }
}

function customWindow(filters: Filters, latest: number) {
  const values = [filters.start, filters.end]
  if (!values.every(x => /^\d{4}-\d{2}-\d{2}T\d{2}:00$/.test(x))) return null
  const [start, end] = values.map(x => Date.parse(x + ':00Z'))
  if (!Number.isFinite(start + end) || start >= end || end > latest || end - start > 366 * 24 * HOUR) return null
  if (utcInput(start) !== filters.start || utcInput(end) !== filters.end) return null
  return [new Date(start).toISOString(), new Date(end).toISOString()]
}

function presetStart(span: string, now: number, end: number) {
  if (span === 'today') return utcDayStart(now)
  const days = Number(span)
  return [1, 7, 30, 90].includes(days) ? end - days * DAY : null
}

function addWindow(query: URLSearchParams, filters: Filters, now: number) {
  if (filters.span === 'all') { query.set('all_time', 'true'); return true }
  const end = observationEnd(now)
  const start = presetStart(filters.span, now, end)
  const values = filters.span === 'custom' ? customWindow(filters, end) : start === null ? null :
    [new Date(start).toISOString(), new Date(end).toISOString()]
  if (!values) return false
  query.set('start', values[0]); query.set('end', values[1]); return true
}

export function includesCurrentDay(start: string, end: string, now: number) {
  return Date.parse(start) < observationEnd(now) && Date.parse(end) > utcDayStart(now)
}

function addExclusions(query: URLSearchParams, hidden: Exclusions) {
  if (hidden.subscription.length) query.set('exclude_subscription_uuids', hidden.subscription.join(','))
  if (hidden.node.length) query.set('exclude_node_uuids', hidden.node.join(','))
}

export function rankingQuery(filters: Filters, hidden: Exclusions, offset: number, now: number, parent?: string) {
  const group = parent ? opposite(filters.group) : filters.group
  const query = new URLSearchParams({ group_by: group, sort: filters.metric, period: filters.period, limit: String(PAGE_SIZE), offset: String(offset) })
  if (!addWindow(query, filters, now)) return null
  if (filters.nodeId) query.set('node_uuid', filters.nodeId)
  if (filters.subscriptionId) query.set('subscription_uuid', filters.subscriptionId)
  if (parent) query.set(filters.group + '_uuid', parent)
  if (filters.status) query.set('status', filters.status)
  if (!filters.include) addExclusions(query, hidden)
  return query.toString()
}

export function loadHidden(text: string | null): Exclusions {
  try {
    const value = JSON.parse(text || '{}')
    const ids = (key: GroupBy) => (Array.isArray(value[key]) ? value[key] : []).filter((id: unknown) =>
      typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)).slice(0, MAX_EXCLUDED)
    return { node: ids('node'), subscription: ids('subscription') }
  } catch { return noExclusions() }
}

export function toggleHidden(previous: Exclusions, group: GroupBy, id: string): Exclusions {
  const ids = previous[group]
  if (ids.length >= MAX_EXCLUDED && !ids.includes(id)) return previous
  const next = ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]
  return { ...previous, [group]: next }
}

export function byteLabel(value: string) {
  return BigInt(value).toLocaleString('ru-RU') + ' Б'
}

export function readableBytes(raw: string) {
  const size = BigInt(raw)
  if (size < 1024n) return byteLabel(raw)
  const units = ['КиБ', 'МиБ', 'ГиБ', 'ТиБ', 'ПиБ', 'ЭиБ']
  let divisor = 1024n
  let index = 0
  while (index < units.length - 1 && size >= divisor * 1024n) { divisor *= 1024n; index++ }
  const tenths = size * 10n / divisor
  return (tenths / 10n).toLocaleString('ru-RU') + ',' + String(tenths % 10n) + ' ' + units[index]
}

export function sharePercent(value: string, total: string) {
  const denominator = BigInt(total)
  return denominator > 0n ? Number(BigInt(value) * 10000n / denominator) / 100 : 0
}

export function chartBars(buckets: Bucket[], metric: Direction, start: string, end: string, period: Period) {
  const closed = buckets.filter(b => !b.incomplete && b.sample_count > 0)
  const max = closed.reduce((acc, b) => BigInt(b[metric]) > acc ? BigInt(b[metric]) : acc, 0n)
  const from = Date.parse(start), range = Date.parse(end) - from
  if (range <= 0) return []
  const width = Math.min(100, 100 * HOUR * (period === 'day' ? 24 : 1) / range)
  return closed.map(b => ({ key: b.period_start, value: b[metric], height: sharePercent(b[metric], String(max)), width,
    x: (Date.parse(b.period_start) - from) / range * 100 }))
}
