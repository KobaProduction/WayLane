import { $fetch } from '@/shared/api/http'

export type GroupBy = 'subscription' | 'node'
export type Direction = 'total_bytes' | 'upload' | 'download'
export type Period = 'hour' | 'day'
export type Counters = Record<Direction, string>
export type RankingRow = Counters & { id: string; name: string | null; status: string | null; sample_count: number }
export type Bucket = Counters & { period_start: string; sample_count: number; incomplete: boolean }
export type TrafficRanking = {
  group_by: GroupBy; direction_available: true; source: 'node_agent_xray_usage_hours'; granularity: 'observation_utc_hour'; billing_authoritative: false
  start: string | null; end: string | null; period: Period; coverage_start: string | null; coverage_end: string | null
  limit: number; offset: number; has_more: boolean; total_groups: number
  total_upload: string; total_download: string; total_bytes: string; sample_count: number
  rows: RankingRow[]; buckets: Bucket[]
}

export function readTrafficRanking(query: string, signal: AbortSignal) {
  return $fetch<TrafficRanking>('/api/business-analytics/traffic-ranking?' + query, { signal })
}
