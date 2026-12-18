type ArchiveNode = { id: number; name: string; status: string; core_id: number | null }
type SubscriptionItem = { uuid: string; status: string; online_at: string | null }
export type ArchiveCatalog = { nodes: ArchiveNode[]; subscriptions: SubscriptionItem[]; catalog_truncated: boolean }
type MatrixRow = { subscription_uuid: string; status: string; node_id: number; node_name: string; total_bytes: number; last_recorded_at: string | null }
export type ArchiveMatrix = { rows: MatrixRow[]; truncated: boolean; direction_available: boolean }
export type ArchiveTrafficSeries = {
  series: { id: string | number; name: string; total_bytes: number }[]
  rows: { period_start: string; series_id: string | number; total_bytes: number }[]
  truncated: boolean
}
export type ArchiveHistoryRow = { period_start: string; node_id: string | number; node_name: string; total_bytes: number; upload: number | null; download: number | null }
export type ArchiveHistory = { rows: ArchiveHistoryRow[]; truncated: boolean; direction_available: boolean; source: string }
export type DeviceStatisticsEntry = { name: string; count: number }
export type DeviceStatistics = {
  systems: DeviceStatisticsEntry[]; versions: DeviceStatisticsEntry[]; models: DeviceStatisticsEntry[]; user_agents: DeviceStatisticsEntry[]
  recent: { subscription_uuid: string; system: string | null; version: string | null; model: string | null; last_used_at: string | null }[]
}
