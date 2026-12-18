import { $fetch } from '@/shared/api/http'

type Node = { id: number; name: string; status: string; core_id: number | null }
type SubscriptionItem = { uuid: string; status: string; online_at: string | null }
export type Catalog = { nodes: Node[]; subscriptions: SubscriptionItem[]; catalog_truncated: boolean }
type MatrixRow = { subscription_uuid: string; status: string; node_id: number; node_name: string; total_bytes: number; last_recorded_at: string | null }
export type Matrix = { rows: MatrixRow[]; truncated: boolean; direction_available: boolean }
export type TrafficSeries = {
  series: { id: string | number; name: string; total_bytes: number }[]
  rows: { period_start: string; series_id: string | number; total_bytes: number }[]
  truncated: boolean
}
export type HistoryRow = { period_start: string; node_id: string | number; node_name: string; total_bytes: number; upload: number | null; download: number | null }
export type History = { rows: HistoryRow[]; truncated: boolean; direction_available: boolean; source: string }
export type DeviceEntry = { name: string; count: number }
export type Devices = {
  systems: DeviceEntry[]; versions: DeviceEntry[]; models: DeviceEntry[]; user_agents: DeviceEntry[]
  recent: { subscription_uuid: string; system: string | null; version: string | null; model: string | null; last_used_at: string | null }[]
}
type AutonomousNode = {
  node_uuid: string
  display_name: string
  status: string
  wss_fresh: boolean
  last_seen_at: string | null
  cpu_logical_count: number | null
  memory_total_bytes: number | null
  memory_available_bytes: number | null
  uptime_seconds: number | null
  total_uplink: string
  total_downlink: string
}
export type AutonomousSummary = {
  billing_authoritative: false
  traffic_kind: 'cumulative_xray_stats_not_bandwidth_speed'
  nodes: AutonomousNode[]
  registered_nodes: number
  fresh_wss_nodes: number
}
const base = '/api/business-analytics'
export const analyticsApi = {
  catalog: (signal: AbortSignal) => $fetch<Catalog>(base + '/catalog', { signal }),
  devices: (query: URLSearchParams, signal: AbortSignal) => $fetch<Devices>(base + '/devices?' + query, { signal }),
  matrix: (query: URLSearchParams, signal: AbortSignal) => $fetch<Matrix>(base + '/matrix?' + query, { signal }),
  series: (query: URLSearchParams, signal: AbortSignal) => $fetch<TrafficSeries>(base + '/traffic-series?' + query, { signal }),
  history: (query: URLSearchParams, signal: AbortSignal) => $fetch<History>(base + '/nodes?' + query, { signal }),
  autonomousSummary: (signal: AbortSignal) => $fetch<AutonomousSummary>('/api/node-registry/analytics/summary', { signal }),
}
