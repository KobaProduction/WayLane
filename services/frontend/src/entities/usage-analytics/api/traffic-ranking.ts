import { $fetch } from '@/shared/api/http'
import type { TrafficRanking } from '../model/traffic-ranking-types'

export function readTrafficRanking(query: string, signal: AbortSignal) {
  return $fetch<TrafficRanking>('/api/business-analytics/traffic-ranking?' + query, { signal })
}
