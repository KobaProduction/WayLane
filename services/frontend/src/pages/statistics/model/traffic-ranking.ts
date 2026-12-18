import { RANKING_MAX_EXCLUDED, type RankingExclusions, type TrafficDirection, type TrafficGroupBy,
  type TrafficPeriod, type TrafficRankingBucket } from '@/entities/usage-analytics'

const HOUR = 3600000
const DAY = HOUR * 24
export const metricLabels: Record<TrafficDirection, string> = { total_bytes: 'Всего', upload: 'Отправлено', download: 'Получено' }
export const noExclusions = (): RankingExclusions => ({ node: [], subscription: [] })
export const subscriptionStates: Record<string, string> = {
  active: 'Активна', disabled: 'Отключена', on_hold: 'В ожидании', limited: 'Лимит исчерпан', expired: 'Истекла',
}
export function loadHidden(text: string | null): RankingExclusions {
  try {
    const value = JSON.parse(text || '{}')
    const ids = (key: TrafficGroupBy) => (Array.isArray(value[key]) ? value[key] : []).filter((id: unknown) =>
      typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)).slice(0, RANKING_MAX_EXCLUDED)
    return { node: ids('node'), subscription: ids('subscription') }
  } catch { return noExclusions() }
}

export function toggleHidden(previous: RankingExclusions, group: TrafficGroupBy, id: string): RankingExclusions {
  const ids = previous[group]
  if (ids.length >= RANKING_MAX_EXCLUDED && !ids.includes(id)) return previous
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

function chartInterval(bucket: TrafficRankingBucket, from: number, to: number, duration: number) {
  const start = Date.parse(bucket.period_start)
  const left = Math.max(start, from)
  const right = Math.min(start + duration, to)
  if (!(right > left) || bucket.sample_count <= 0) return []
  return [{ bucket, x: (left - from) / (to - from) * 100, width: (right - left) / (to - from) * 100 }]
}

export function chartBars(buckets: TrafficRankingBucket[], metric: TrafficDirection, start: string, end: string, period: TrafficPeriod) {
  const from = Date.parse(start), to = Date.parse(end)
  if (!(to > from)) return []
  const points = buckets.flatMap(bucket => chartInterval(bucket, from, to, period === 'day' ? DAY : HOUR))
  const max = points.reduce((largest, { bucket }) => BigInt(bucket[metric]) > largest ? BigInt(bucket[metric]) : largest, 0n)
  return points.map(({ bucket, x, width }) => ({
    key: bucket.period_start, value: bucket[metric], incomplete: bucket.incomplete,
    height: sharePercent(bucket[metric], String(max)), x, width,
  }))
}
