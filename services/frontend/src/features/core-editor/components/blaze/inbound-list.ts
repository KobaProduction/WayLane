import type { RealityListener } from './native-reality-fields'
import type { ProxyEntry } from './local-proxy-editor'
import type { NativeWireGuardPeerInventory, WireGuardListener } from './native-wireguard-fields'
import type { XhttpListener } from './xhttp-editor'

export type NativeTlsListener = { name: string; target_count: number; bindable_count: number }

export type NativeInboundSnapshot = {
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

/** Re-project a guarded JSON draft into the visual Inbounds adapters without exposing protected values. */
export function nativeInboundSnapshotFromProtectedEntries(
  entries: unknown, base: NativeInboundSnapshot,
): NativeInboundSnapshot {
  if (!Array.isArray(entries)) return base
  const previous = {
    proxies: new Map(base.proxies.map(item => [item.name, item])),
    xhttp: new Map(base.xhttp.map(item => [item.name, item])),
    wireguard: new Map(base.wireguard.map(item => [item.name, item])),
    wireguardPeers: new Map(base.wireguard_peers.map(item => [item.name, item])),
    reality: new Map(base.reality.map(item => [item.name, item])),
  }
  const proxies: ProxyEntry[] = []
  const xhttp: XhttpListener[] = []
  const wireguard: WireGuardListener[] = []
  const wireguardPeers: NativeWireGuardPeerInventory[] = []
  const reality: RealityListener[] = []

  for (const entry of entries) {
    if (!nativeRecord(entry) || typeof entry.name !== 'string' || !nativeRecord(entry.protocol)) continue
    const name = entry.name
    const protocol = entry.protocol
    const kind = protocol.type
    if (kind === 'mixed' || kind === 'socks') {
      const old = previous.proxies.get(name)
      const address = typeof entry.address === 'string' ? entry.address : old?.address ?? ''
      const hasCredential = (value: unknown) =>
        typeof value === 'string' ? value.length > 0 : protectedValue(value) ? old?.has_credentials ?? false : false
      proxies.push({
        name, kind, address,
        has_credentials: hasCredential(protocol.username) || hasCredential(protocol.password),
      })
      continue
    }
    if (kind === 'xhttp') {
      const old = previous.xhttp.get(name)
      const address = nativeAddress(entry.address, {
        host: old?.bind_host ?? '127.0.0.1', port: old?.port ?? 0,
      })
      xhttp.push({
        name, bind_host: address.host, port: address.port,
        path: typeof protocol.path === 'string' ? protocol.path : old?.path ?? '',
        has_private_decryption: old?.has_private_decryption ?? false,
      })
      continue
    }
    if (kind === 'wireguard') {
      const old = previous.wireguard.get(name)
      const address = nativeAddress(entry.address, {
        host: old?.bind_host ?? '0.0.0.0', port: old?.port ?? 0,
      })
      const peerInventory = previous.wireguardPeers.get(name)
      const hasPeerArray = Array.isArray(protocol.peers)
      const peerSource: unknown[] = Array.isArray(protocol.peers) ? protocol.peers : []
      const peers = hasPeerArray ? peerSource.length : old?.peer_count ?? 0
      const peerItems = hasPeerArray ? peerSource.map((value, index) => {
        const previousPeer = peerInventory?.peers.find(peer => peer.index === index)
        const peer = nativeRecord(value) ? value : {}
        const allowed = Array.isArray(peer.allowed_ips) ? peer.allowed_ips[0] : undefined
        const protectedPsk = protectedValue(peer.pre_shared_key)
        return {
          index,
          allowed_ip: typeof allowed === 'string' ? allowed : previousPeer?.allowed_ip ?? '',
          has_pre_shared_key: typeof peer.pre_shared_key === 'string' ? peer.pre_shared_key.length > 0
            : protectedPsk ? previousPeer?.has_pre_shared_key ?? false : false,
          preset_fields: previousPeer?.preset_fields ?? [],
        }
      }) : peerInventory?.peers ?? []
      wireguardPeers.push({
        revision: base.revision, name, editable: peerInventory?.editable ?? false,
        peer_count: peers, peers: peerItems,
      })
      const hasPrivateKey = typeof protocol.private_key === 'string'
        ? protocol.private_key.length > 0
        : protectedValue(protocol.private_key) ? old?.has_private_key ?? false : false
      const amnezia = nativeRecord(protocol.amnezia) && old?.amnezia ? {
        ...old.amnezia,
        s1: typeof protocol.amnezia.s1 === 'number' ? protocol.amnezia.s1 : old.amnezia.s1,
        s2: typeof protocol.amnezia.s2 === 'number' ? protocol.amnezia.s2 : old.amnezia.s2,
        h1: typeof protocol.amnezia.h1 === 'number' ? protocol.amnezia.h1 : old.amnezia.h1,
        h2: typeof protocol.amnezia.h2 === 'number' ? protocol.amnezia.h2 : old.amnezia.h2,
        h3: typeof protocol.amnezia.h3 === 'number' ? protocol.amnezia.h3 : old.amnezia.h3,
        h4: typeof protocol.amnezia.h4 === 'number' ? protocol.amnezia.h4 : old.amnezia.h4,
      } : nativeRecord(protocol.amnezia) ? old?.amnezia ?? null : null
      wireguard.push({
        name, bind_host: address.host, port: address.port,
        mtu: typeof protocol.mtu === 'number' ? protocol.mtu : old?.mtu ?? 1408,
        peer_count: peers, has_private_key: hasPrivateKey, amnezia,
      })
      continue
    }
    if (kind === 'tls' && Array.isArray(protocol.reality_targets)) {
      const old = previous.reality.get(name)
      const address = nativeAddress(entry.address, {
        host: old?.bind_host ?? '0.0.0.0', port: old?.port ?? 0,
      })
      const targets = protocol.reality_targets
      const hasPrivateKey = targets.some(target => {
        if (!nativeRecord(target) || !nativeRecord(target.fields)) return false
        const value = target.fields.private_key
        return typeof value === 'string' ? value.length > 0
          : protectedValue(value) ? old?.has_private_key ?? false : false
      })
      reality.push({
        name, bind_host: address.host, port: address.port,
        target_count: targets.length, has_private_key: hasPrivateKey,
      })
    }
  }

  return { ...base, proxies, xhttp, wireguard, wireguard_peers: wireguardPeers, reality }
}

export type NativeInboundRow = {
  name: string
  protocol: string
  address: string
  detail: string
  kind: 'local' | 'xhttp' | 'wg' | 'reality' | 'tls' | 'other'
  editable: boolean
}

/** Unite safe projections under the original PasarGuard inbound list.
 * Optional labels keep this pure transformer independent of browser/i18n state. */
export function nativeInboundRows(
  proxies: readonly ProxyEntry[], xhttp: readonly XhttpListener[], knownNames: readonly string[],
  wireguard: readonly WireGuardListener[] = [], reality: readonly RealityListener[] = [],
  format?: (key: string, values?: Record<string, number>) => string,
  tls: readonly NativeTlsListener[] = [],
): NativeInboundRow[] {
  const text = (key: string, fallback: string, values?: Record<string, number>) => format ? format(key, values) : fallback
  const rows: NativeInboundRow[] = [
    ...proxies.map(entry => ({
      name: entry.name, protocol: entry.kind.toUpperCase(), address: entry.address,
      detail: entry.has_credentials ? text('inboundAuth', 'Авторизация настроена') : text('inboundNoAuth', 'Без авторизации'),
      kind: 'local' as const, editable: true,
    })),
    ...xhttp.map(entry => ({
      name: entry.name, protocol: 'VLESS / XHTTP', address: `${entry.bind_host}:${entry.port}`,
      detail: `${entry.path} · ${entry.has_private_decryption ? text('inboundEncrypted', 'Защищённое шифрование') : text('inboundNoDecryption', 'Decryption: none')}`,
      kind: 'xhttp' as const, editable: true,
    })),
    ...reality.map(entry => ({
      name: entry.name, protocol: 'REALITY / VLESS', address: `${entry.bind_host}:${entry.port}`,
      detail: `${text('inboundTargetCount', `Targets: ${entry.target_count}`, { count: entry.target_count })} · ${entry.has_private_key ? text('inboundProtectedKey', 'Protected key') : text('inboundNoKey', 'No key')}`,
      kind: 'reality' as const, editable: true,
    })),
    ...wireguard.map(entry => ({
      name: entry.name, protocol: entry.amnezia ? 'AmneziaWG 3.1' : 'WireGuard',
      address: `${entry.bind_host}:${entry.port}`,
      detail: `MTU ${entry.mtu} · ${text('inboundPeerCount', `${entry.peer_count} peers`, { count: entry.peer_count })} · ${entry.has_private_key ? text('inboundProtectedKey', 'Protected key') : text('inboundNoKey', 'No key')}`,
      kind: 'wg' as const, editable: true,
    })),
    ...tls.map(entry => ({
      name: entry.name, protocol: 'TLS', address: '—',
      detail: `${text('inboundTargetCount', `Targets: ${entry.target_count}`, { count: entry.target_count })} · ${text('inboundTlsBindable', `Bind-compatible: ${entry.bindable_count}`, { count: entry.bindable_count })}`,
      kind: 'tls' as const, editable: false,
    })),
  ]
  const mapped = new Set(rows.map(entry => entry.name))
  for (const name of knownNames) {
    if (!mapped.has(name)) rows.push({
      name, protocol: text('inboundOtherProtocol', 'Другой native inbound'), address: '—',
      detail: text('inboundOtherDetail', 'Сохранён; для редактирования нужен совместимый адаптер'), kind: 'other', editable: false,
    })
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}
