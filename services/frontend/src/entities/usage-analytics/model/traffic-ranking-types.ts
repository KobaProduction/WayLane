export type TrafficGroupBy = 'subscription' | 'node'
export type TrafficDirection = 'total_bytes' | 'upload' | 'download'
export type TrafficPeriod = 'hour' | 'day'
export type TrafficCounters = Record<TrafficDirection, string>
export type TrafficRankingRow = TrafficCounters & { has_peers: boolean; id: string; name: string | null; status: string | null; sample_count: number }
export type TrafficRankingBucket = TrafficCounters & { period_start: string; sample_count: number; incomplete: boolean }
export type TrafficRanking = {
  group_by: TrafficGroupBy; direction_available: true; source: 'node_agent_xray_usage_hours' | 'node_subscription_usage_hours'; granularity: 'observation_utc_hour'; billing_authoritative: false
  start: string | null; end: string | null; period: TrafficPeriod; coverage_start: string | null; coverage_end: string | null
  limit: number; offset: number; has_more: boolean; total_groups: number
  total_upload: string; total_download: string; total_bytes: string; sample_count: number
  rows: TrafficRankingRow[]; buckets: TrafficRankingBucket[]
}
