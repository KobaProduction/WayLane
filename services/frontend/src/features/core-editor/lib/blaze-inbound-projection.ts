import type { ProxyEntry, RealityListener, WireGuardListener, XhttpListener, HysteriaListener, NativeTlsListener } from '../model/blaze/runtime-snapshots'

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
    detail: entry.has_credentials
      ? [text('inboundAuth', 'Авторизация настроена'), entry.account_count].filter(Boolean).join(' · ')
      : text('inboundNoAuth', 'Без авторизации'),
    kind: 'local', editable: true,
  }
}

function xhttpRow(entry: XhttpListener, text: InboundLabels): NativeInboundRow {
  const encryption = entry.has_private_decryption ? text('inboundEncrypted', 'Защищённое шифрование') : text('inboundNoDecryption', 'Decryption: none')
  return {
    name: entry.name, protocol: 'VLESS', address: `${entry.bind_host}:${entry.port}`,
    detail: `XHTTP · ${entry.path} · ${encryption}`, kind: 'xhttp', editable: true,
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
    name: entry.name, protocol: 'VLESS', address: `${entry.bind_host}:${entry.port}`,
    detail: `TCP · REALITY · ${targetCountLabel(text, entry.target_count)} · ${privateKeyLabel(text, entry.has_private_key)}`,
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
