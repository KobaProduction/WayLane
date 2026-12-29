import { $fetch } from '@/shared/api/http'
import type { TrafficRanking } from '../model/traffic-ranking-types'

export type TunnelTraffic = {
  has_more: boolean
  rows: Array<{
    device: string | null; device_id: string; peer_id: string; configuration: string | null
    config_id: string; inbound: string; upload: string; download: string
  }>
}

export function readTunnelTraffic(query: string, signal: AbortSignal) {
  return $fetch<TunnelTraffic>('/api/business-analytics/tunnel-usage?' + query, { signal })
}

export function readTrafficRanking(query: string, signal: AbortSignal) {
  return $fetch<TrafficRanking>('/api/business-analytics/traffic-ranking?' + query, { signal })
}
