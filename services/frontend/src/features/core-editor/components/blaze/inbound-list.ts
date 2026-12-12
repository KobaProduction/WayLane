import type { RealityListener } from './native-reality-fields'
import type { ProxyEntry } from './local-proxy-editor'
import type { WireGuardListener } from './native-wireguard-fields'
import type { XhttpListener } from './xhttp-editor'

export type NativeTlsListener = { name: string; target_count: number; bindable_count: number }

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
