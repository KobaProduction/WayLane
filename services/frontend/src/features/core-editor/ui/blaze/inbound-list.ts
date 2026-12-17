import type { EndpointSelection } from './endpoint-dialog'
import type { RealityListener } from './native-reality-fields'
import type { ProxyEntry } from './local-proxy-editor'
import type { NativeWireGuardPeerInventory, WireGuardListener } from './native-wireguard-fields'
import type { XhttpListener } from './xhttp-editor'

export type NativeTlsListener = { name: string; target_count: number; bindable_count: number }

export type HysteriaListener = { name: string; address: string; udp_enabled: boolean }

export type NativeInboundSnapshot = {
  dependencies?: import('./native-entry-remove-dialog').EntryDependencies

  endpoints?: Required<EndpointSelection>[]
  hysteria?: HysteriaListener[]
  revision: number
  proxies: ProxyEntry[]
  xhttp: XhttpListener[]
  wireguard: WireGuardListener[]
  wireguard_peers: NativeWireGuardPeerInventory[]
  reality: RealityListener[]
  tls: NativeTlsListener[]
}

type NativeJsonRecord = Record<string, unknown>

function nativeRecord(value: unknown): value is NativeJsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function protectedValue(value: unknown): boolean {
  return nativeRecord(value) && typeof value.$waylane_protected === 'string'
}

function nativeAddress(value: unknown, fallback: { host: string; port: number }): { host: string; port: number } {
  if (typeof value !== 'string') return fallback
  const separator = value.lastIndexOf(':')
  if (separator <= 0) return fallback
  const port = Number(value.slice(separator + 1))
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fallback
  return { host: value.slice(0, separator), port }
}

function inboundIndexes(base: NativeInboundSnapshot) {
  return {
    proxies: new Map(base.proxies.map(item => [item.name, item])),
    xhttp: new Map(base.xhttp.map(item => [item.name, item])),
    wireguard: new Map(base.wireguard.map(item => [item.name, item])),
    wireguardPeers: new Map(base.wireguard_peers.map(item => [item.name, item])),
    reality: new Map(base.reality.map(item => [item.name, item])),
  }
}

function credentialPresent(value: unknown, previouslyPresent?: boolean) {
  if (typeof value === 'string') return value.length > 0
  return protectedValue(value) && (previouslyPresent ?? false)
}

function projectProxy(name: string, address: unknown, protocol: NativeJsonRecord, kind: ProxyEntry['kind'], old?: ProxyEntry): ProxyEntry {
  return {
    name, kind, address: typeof address === 'string' ? address : old?.address ?? '',
    has_credentials: credentialPresent(protocol.username, old?.has_credentials) || credentialPresent(protocol.password, old?.has_credentials),
  }
}

function projectXhttp(name: string, address: unknown, protocol: NativeJsonRecord, old?: XhttpListener): XhttpListener {
  const { host, port } = nativeAddress(address, { host: old?.bind_host ?? '127.0.0.1', port: old?.port ?? 0 })
  return {
    name, bind_host: host, port,
    path: typeof protocol.path === 'string' ? protocol.path : old?.path ?? '',
    has_private_decryption: old?.has_private_decryption ?? false,
  }
}

function projectWireGuardPeer(value: unknown, index: number, previous?: NativeWireGuardPeerInventory) {
  const earlier = previous?.peers.find(peer => peer.index === index)
  const peer = nativeRecord(value) ? value : {}
  const allowed = Array.isArray(peer.allowed_ips) ? peer.allowed_ips[0] : undefined
  return {
    index, allowed_ip: typeof allowed === 'string' ? allowed : earlier?.allowed_ip ?? '',
    has_pre_shared_key: credentialPresent(peer.pre_shared_key, earlier?.has_pre_shared_key),
    preset_fields: earlier?.preset_fields ?? [],
  }
}

function projectWireGuardInventory(
  name: string, revision: number, peers: unknown, old?: WireGuardListener, previous?: NativeWireGuardPeerInventory,
): NativeWireGuardPeerInventory {
  const editable = previous?.editable ?? false
  if (!Array.isArray(peers)) {
    return { revision, name, editable, peer_count: old?.peer_count ?? 0, peers: previous?.peers ?? [] }
  }
  return { revision, name, editable, peer_count: peers.length, peers: peers.map((value, index) => projectWireGuardPeer(value, index, previous)) }
}

const AWG_PROJECTION_FIELDS = ['s1', 's2', 'h1', 'h2', 'h3', 'h4'] as const

function projectAmnezia(value: unknown, old: WireGuardListener['amnezia'] | undefined): WireGuardListener['amnezia'] {
  if (!nativeRecord(value) || !old) return null
  const projected = { ...old }
  for (const key of AWG_PROJECTION_FIELDS) {
    const field = value[key]
    if (typeof field === 'number') projected[key] = field
  }
  return projected
}

function projectWireGuard(name: string, address: unknown, protocol: NativeJsonRecord, peerCount: number, old?: WireGuardListener): WireGuardListener {
  const { host, port } = nativeAddress(address, { host: old?.bind_host ?? '0.0.0.0', port: old?.port ?? 0 })
  return {
    name, bind_host: host, port,
    mtu: typeof protocol.mtu === 'number' ? protocol.mtu : old?.mtu ?? 1408,
    peer_count: peerCount,
    has_private_key: credentialPresent(protocol.private_key, old?.has_private_key),
    amnezia: projectAmnezia(protocol.amnezia, old?.amnezia),
  }
}

function realityTargetCredential(target: unknown, known?: boolean) {
  return nativeRecord(target) && nativeRecord(target.fields) && credentialPresent(target.fields.private_key, known)
}

function projectReality(name: string, address: unknown, targets: unknown[], old?: RealityListener): RealityListener {
  const { host, port } = nativeAddress(address, { host: old?.bind_host ?? '0.0.0.0', port: old?.port ?? 0 })
  return {
    name, bind_host: host, port, target_count: targets.length,
    has_private_key: targets.some(target => realityTargetCredential(target, old?.has_private_key)),
  }
}

type InboundIndexes = ReturnType<typeof inboundIndexes>

function collectWireGuard(snapshot: NativeInboundSnapshot, previous: InboundIndexes, name: string, address: unknown, protocol: NativeJsonRecord) {
  const old = previous.wireguard.get(name)
  const inventory = projectWireGuardInventory(name, snapshot.revision, protocol.peers, old, previous.wireguardPeers.get(name))
  snapshot.wireguard_peers.push(inventory)
  snapshot.wireguard.push(projectWireGuard(name, address, protocol, inventory.peer_count, old))
}

function collectInboundEntry(snapshot: NativeInboundSnapshot, previous: InboundIndexes, name: string, entry: unknown) {
  if (!nativeRecord(entry) || !nativeRecord(entry.protocol)) return
  const { protocol, address } = entry
  switch (protocol.type) {
    case 'mixed':
    case 'socks':
      snapshot.proxies.push(projectProxy(name, address, protocol, protocol.type, previous.proxies.get(name)))
      break
    case 'xhttp':
      snapshot.xhttp.push(projectXhttp(name, address, protocol, previous.xhttp.get(name)))
      break
    case 'wireguard':
      collectWireGuard(snapshot, previous, name, address, protocol)
      break
    case 'tls':
      if (Array.isArray(protocol.reality_targets)) snapshot.reality.push(projectReality(name, address, protocol.reality_targets, previous.reality.get(name)))
  }
}

/** Re-project a guarded JSON draft without exposing protected values. */
export function nativeInboundSnapshotFromProtectedDocument(document: unknown, base: NativeInboundSnapshot): NativeInboundSnapshot {
  if (!nativeRecord(document) || document.version !== 1 || !nativeRecord(document.inbounds)) return base
  const previous = inboundIndexes(base)
  const snapshot = { ...base, proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [] }
  for (const [name, entry] of Object.entries(document.inbounds)) collectInboundEntry(snapshot, previous, name, entry)
  return snapshot
}

export type NativeInboundRow = {
  name: string
  protocol: string
  address: string
  detail: string
  kind: 'local' | 'xhttp' | 'wg' | 'reality' | 'tls' | 'hysteria' | 'other'
  editable: boolean
}

type InboundLabels = (key: string, fallback: string, values?: Record<string, number>) => string

function hysteriaRow(entry: HysteriaListener): NativeInboundRow {
  return {
    name: entry.name, protocol: 'Hysteria2', address: entry.address,
    detail: entry.udp_enabled ? 'QUIC · UDP' : 'QUIC', kind: 'hysteria', editable: true,
  }
}

function proxyRow(entry: ProxyEntry, text: InboundLabels): NativeInboundRow {
  return {
    name: entry.name, protocol: entry.kind.toUpperCase(), address: entry.address,
    detail: entry.has_credentials ? text('inboundAuth', 'Авторизация настроена') : text('inboundNoAuth', 'Без авторизации'),
    kind: 'local', editable: true,
  }
}

function xhttpRow(entry: XhttpListener, text: InboundLabels): NativeInboundRow {
  const encryption = entry.has_private_decryption ? text('inboundEncrypted', 'Защищённое шифрование') : text('inboundNoDecryption', 'Decryption: none')
  return {
    name: entry.name, protocol: 'VLESS / XHTTP', address: `${entry.bind_host}:${entry.port}`,
    detail: `${entry.path} · ${encryption}`, kind: 'xhttp', editable: true,
  }
}

function privateKeyLabel(text: InboundLabels, hasKey: boolean) {
  return hasKey ? text('inboundProtectedKey', 'Protected key') : text('inboundNoKey', 'No key')
}

function targetCountLabel(text: InboundLabels, count: number) {
  return text('inboundTargetCount', `Targets: ${count}`, { count })
}

function realityRow(entry: RealityListener, text: InboundLabels): NativeInboundRow {
  return {
    name: entry.name, protocol: 'REALITY / VLESS', address: `${entry.bind_host}:${entry.port}`,
    detail: `${targetCountLabel(text, entry.target_count)} · ${privateKeyLabel(text, entry.has_private_key)}`,
    kind: 'reality', editable: true,
  }
}

function wireGuardRow(entry: WireGuardListener, text: InboundLabels): NativeInboundRow {
  const peers = text('inboundPeerCount', `${entry.peer_count} peers`, { count: entry.peer_count })
  return {
    name: entry.name, protocol: entry.amnezia ? 'AmneziaWG 3.1' : 'WireGuard', address: `${entry.bind_host}:${entry.port}`,
    detail: `MTU ${entry.mtu} · ${peers} · ${privateKeyLabel(text, entry.has_private_key)}`,
    kind: 'wg', editable: true,
  }
}

function tlsRow(entry: NativeTlsListener, text: InboundLabels): NativeInboundRow {
  const bindable = text('inboundTlsBindable', `Bind-compatible: ${entry.bindable_count}`, { count: entry.bindable_count })
  return {
    name: entry.name, protocol: 'TLS', address: '—', detail: `${targetCountLabel(text, entry.target_count)} · ${bindable}`,
    kind: 'tls', editable: false,
  }
}

function appendUnknownRows(rows: NativeInboundRow[], knownNames: readonly string[], text: InboundLabels) {
  const mapped = new Set(rows.map(entry => entry.name))
  for (const name of knownNames) {
    if (!mapped.has(name)) rows.push({
      name, protocol: text('inboundOtherProtocol', 'Другой native inbound'), address: '—',
      detail: text('inboundOtherDetail', 'Сохранён; для редактирования нужен совместимый адаптер'), kind: 'other', editable: false,
    })
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}

/** Unite safe projections under the shared inbound list. */
export function nativeInboundRows(
  proxies: readonly ProxyEntry[], xhttp: readonly XhttpListener[], knownNames: readonly string[],
  wireguard: readonly WireGuardListener[] = [], reality: readonly RealityListener[] = [],
  format?: (key: string, values?: Record<string, number>) => string,
  tls: readonly NativeTlsListener[] = [],
  hysteria: readonly HysteriaListener[] = [],
): NativeInboundRow[] {
  const text: InboundLabels = (key, fallback, values) => format ? format(key, values) : fallback
  const rows = [
    ...hysteria.map(hysteriaRow),
    ...proxies.map(entry => proxyRow(entry, text)),
    ...xhttp.map(entry => xhttpRow(entry, text)),
    ...reality.map(entry => realityRow(entry, text)),
    ...wireguard.map(entry => wireGuardRow(entry, text)),
    ...tls.map(entry => tlsRow(entry, text)),
  ]
  return appendUnknownRows(rows, knownNames, text)
}
