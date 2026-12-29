import { getErrorStatus } from '@/shared/lib/error-utils'
import { useEffect, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { localInput, readTrafficRanking, rankingQuery, type RankingExclusions, type RankingFilters, type TrafficRanking } from '@/entities/usage-analytics'
import { loadHidden, noExclusions } from './traffic-ranking'

export type TrafficScope = { filters: RankingFilters; hidden: RankingExclusions; now: number; revision: string }
export type Comparison = { id: string; label: string; color: string }
const storageKey = 'waylane:node-usage-hidden-v1'

export function useHiddenGroups() {
  const [hidden, setHidden] = useState(() => {
    try { return loadHidden(localStorage.getItem(storageKey)) } catch { return noExclusions() }
  })
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(hidden)) } catch { /* Optional local preference. */ }
  }, [hidden])
  return [hidden, setHidden] as const
}

export function rankingError(error: unknown) {
  const status = getErrorStatus(error)
  if (status === 401) return 'trafficView.expired'
  if (status === 403) return 'trafficView.denied'
  if (status === 422) return 'trafficView.badFilters'
  return 'serverStats.error'
}

function request(query: string | null, revision: string) {
  return {
    queryKey: ['node-traffic', query, revision],
    queryFn: ({ signal }: { signal: AbortSignal }) => readTrafficRanking(query!, signal),
    enabled: !!query,
    gcTime: 30000,
    staleTime: 10000,
  }
}

export function useTrafficRanking({ filters, hidden, now, revision }: TrafficScope, offset: number, parent?: string) {
  const query = rankingQuery(filters, hidden, offset, now, parent)
  const result = useQuery({
    ...request(query, revision),
    placeholderData: (data, prev) => prev?.queryKey[1] === query ? data : undefined,
  })
  return { ...result, invalid: !query }
}

// The all-time aggregate contains no buckets. Only fetch the chart window, keeping the full ranking.
function historyFilters(filters: RankingFilters, data: TrafficRanking) {
  if (filters.span !== 'all' || !data.coverage_start || !data.coverage_end) return filters
  const end = Date.parse(data.coverage_end)
  const start = Math.max(Date.parse(data.coverage_start), end - 366 * 86400000)
  return { ...filters, span: 'custom', period: 'day' as const, start: localInput(start),
    end: localInput(end) }
}

export function useTrafficHistory(scope: TrafficScope, data: TrafficRanking, selected: Comparison[]) {
  const { hidden, revision, now } = scope
  const filters = historyFilters(scope.filters, data)
  const history = useQuery(request(filters !== scope.filters && !selected.length ? rankingQuery(filters, hidden, 0, now) : null, revision))
  const results = useQueries({ queries: selected.map(item => request(rankingQuery(filters, hidden, 0, now, item.id), revision)) })
  const compare = selected.map((item, i) => ({ ...item, metric: filters.metric, buckets: results[i].data?.buckets ?? [] }))
  return {
    history: results[0]?.data ?? history.data ?? data, compare,
    error: results.some(result => result.isError) || (!selected.length && history.isError),
    waiting: results.some(result => result.isPending) || history.isLoading,
  }
}
