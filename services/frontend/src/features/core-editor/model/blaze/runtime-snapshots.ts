import type { ConditionKind } from '../../lib/blaze-conditions'
import type { BlazeRuleChange, PathChange } from '../../lib/blaze-document-draft'
import type { NativeManualBinding } from '../../lib/native-anti-dpi-binding'
import type { EndpointSelection } from './endpoint-selection'

export type EntryDependencies = Record<string, { kind: string; name: string }[]>

/** Safe projection only. Never transfer BlazeCore native chain credentials to the browser. */
export type NativeGroup = {
  endpoint?: EndpointSelection['kind']
  name: string
  strategy: string
  protocols: string[]
  default: string | null
  members: string[]
  editable_policy: boolean
  probe_configured?: boolean
  paths: Array<{ member: string; hops: string[][]; amnezia?: Record<number, NativeAwg> }>
}
export type NativeInboundRoute = {
  policy?: string
  name: string
  protocol: string
  editable: boolean
  mode: 'block' | 'direct' | 'group' | 'unassigned' | 'custom' | 'anti-dpi-auto'
  group_name: string | null
  missing_group: boolean
}
export type NamedPolicy = { name: string; section: 'routing' | 'rule_sets'; count: number; body_editable?: boolean
  references: string[]; used_by: string[]; target: string | null }
export type NamedPath = Omit<PathChange, 'create' | 'operation' | 'url'> & {
  used_by: string[]
  editable: boolean
}
export type NativeRoutingGraph = {
  paths?: NamedPath[]
  dependencies?: EntryDependencies
   policies?: NamedPolicy[]; id: string; revision: number; inbounds: NativeInboundRoute[]; groups: NativeGroup[] }

export type NativeTlsListener = { name: string; target_count: number; bindable_count: number }

export type HysteriaListener = { name: string; address: string; udp_enabled: boolean }

export type NativeInboundSnapshot = {
  dependencies?: EntryDependencies

  endpoints?: Required<EndpointSelection>[]
  hysteria?: HysteriaListener[]
  revision: number
  proxies: ProxyEntry[]
  xhttp: XhttpListener[]
  udp_listeners?: UdpListener[]
  wireguard: WireGuardListener[]
  wireguard_peers: NativeWireGuardPeerInventory[]
  reality: RealityListener[]
  tls: NativeTlsListener[]
}

export type NativeDnsListener = {
  scope?: boolean
  name: string
  protocol: string
  configured: boolean
  server_count: number | null
  editable: boolean
}
export type NativeDnsSnapshot = { revision: number; scopes?: NativeDnsListener[]; listeners: NativeDnsListener[] }

export type NativeRuleSummary = {
  index: number
  kind: ConditionKind | 'any_destination' | 'reference' | 'custom'
  reference?: string
  count: number
  action: 'allow' | 'block'
  destination: string | null
  removable: boolean
  no_resolve?: boolean
}
export type NativeRuleListener = {
  scope?: BlazeRuleChange['scope']
  name: string
  editable: boolean
  rule_count: number
  rules: NativeRuleSummary[]
}
export type NativeRulesSnapshot = { revision: number; listeners: NativeRuleListener[] }

export type AntiDpiTransport = 'tcp' | 'udp'
export type NativeAntiDpiStrategy = { id: string; transport: AntiDpiTransport; defaults: Record<string, unknown>; automatic: boolean }
export type NativeAntiDpiProfile = { name: string; strategy: string; transport: AntiDpiTransport | 'unknown'; options: Record<string, unknown> }
export type NativeAntiDpiAutomatic = { inbound: string; transport: 'https' | 'http3'; profiles: string[] }
export type NativeAntiDpiOverview = {
  revision: number
  profiles: NativeAntiDpiProfile[]
  manual: Array<{ name: string; profile: string; editable: boolean; binding: NativeManualBinding | null }>
  automatic: NativeAntiDpiAutomatic[]
  strategies: NativeAntiDpiStrategy[]
  requires_manual_node_apply: true
}

export type ProxyEntry = { name: string; kind: 'mixed' | 'socks' | 'http'; address: string; has_credentials: boolean; account_count?: number }

export type RealityListener = {
  managed_users?: boolean
  name: string
  bind_host: string
  port: number
  target_count: number
  has_private_key: boolean
}

export type XhttpListener = {
  name: string
  bind_host: string
  port: number
  path: string
  has_private_decryption: boolean
}

export type NativeAwg = { version: '3.1'; s1: number; s2: number; h1: number; h2: number; h3: number; h4: number }

export type UdpListener = { name: string; port: number }

export type WireGuardListener = {
  name: string
  addresses?: string[]
  routes?: string[]
  bind_host: string
  port: number
  mtu: number
  peer_count: number
  has_private_key: boolean
  amnezia: NativeAwg | null
}

export type NativeWireGuardPeer = {
  index: number
  allowed_ip: string
  has_pre_shared_key: boolean
  preset_fields: ('wg.peer_public_key' | 'wg.pre_shared_key')[]
}

export type NativeWireGuardPeerInventory = {
  revision: number
  name: string
  peer_count: number
  can_remove_last?: boolean
  editable: boolean
  peers: NativeWireGuardPeer[]
}
