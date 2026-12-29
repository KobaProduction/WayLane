import type { RegistrationStatus } from './node-registry-overview'

export type NodeRuntimeMetrics = {
  scope: 'agent-runtime'
  agent_version?: string | null
  internal_ips?: string[] | null
  hostname: string
  os: string
  arch: string
  cpu_logical_count: number
  memory_total_bytes: number
  memory_available_bytes: number
  disk_total_bytes: number
  disk_free_bytes: number
  load_1: number
  uptime_seconds: number
}

export type NodeRegistration = {
  node_uuid: string
  connection_mode: 'classic' | 'discovery'
  display_name: string
  status: RegistrationStatus
  node_version: string
  node_image: string | null
  observed_ip: string | null
  reported_ipv4: string | null
  reported_ipv6: string | null
  capabilities: string[]
  last_seen_at: string | null
  machine_metrics: NodeRuntimeMetrics | null
}

/** The backend reports a recent heartbeat, not a live WSS socket inspection. */
export type NodeWssObservation = {
  node_uuid: string
  wss_fresh: boolean
  last_seen_at: string | null
}

export type NodeWssSummary = {
  nodes: NodeWssObservation[]
  fresh_wss_nodes: number
}

type NodeTelemetry = NodeWssObservation & {
  display_name: string
  status: string
  /** Panel receipt, if independently recorded. Not a device sampling time. */
  machine_metrics_received_at?: string | null
  cpu_percent?: number | null
  load_1?: number | null
  disk_total_bytes?: number | null
  disk_free_bytes?: number | null
  cpu_logical_count: number | null
  memory_total_bytes: number | null
  memory_available_bytes: number | null
  uptime_seconds: number | null
  total_uplink: string
  total_downlink: string
}
export type NodeTelemetrySummary = {
  billing_authoritative: false
  traffic_kind: 'cumulative_core_traffic'
  nodes: NodeTelemetry[]
  registered_nodes: number
  fresh_wss_nodes: number
}
