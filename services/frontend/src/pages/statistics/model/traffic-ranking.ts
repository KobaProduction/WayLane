import { RANKING_MAX_EXCLUDED, type RankingExclusions, type TrafficGroupBy } from '@/entities/usage-analytics'

export const noExclusions = (): RankingExclusions => ({ node: [], subscription: [] })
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

export function sharePercent(value: string, total: string) {
  const denominator = BigInt(total)
  return denominator > 0n ? Number(BigInt(value) * 10000n / denominator) / 100 : 0
}
