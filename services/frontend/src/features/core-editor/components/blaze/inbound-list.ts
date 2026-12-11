import type { ProxyEntry } from './local-proxy-editor'
import type { XhttpListener } from './xhttp-editor'

export type NativeInboundRow = {
  name: string
  protocol: string
  address: string
  detail: string
  kind: 'local' | 'xhttp' | 'other'
  editable: boolean
}

/** Unite safe projections under the existing PasarGuard inbound list without ever reading native ciphertext. */
export function nativeInboundRows(proxies: readonly ProxyEntry[], xhttp: readonly XhttpListener[], knownNames: readonly string[]): NativeInboundRow[] {
  const rows: NativeInboundRow[] = [
    ...proxies.map(entry => ({
      name: entry.name, protocol: entry.kind.toUpperCase(), address: entry.address,
      detail: entry.has_credentials ? 'Авторизация настроена' : 'Без авторизации',
      kind: 'local' as const, editable: true,
    })),
    ...xhttp.map(entry => ({
      name: entry.name, protocol: 'VLESS / XHTTP', address: `${entry.bind_host}:${entry.port}`,
      detail: `${entry.path} · ${entry.has_private_decryption ? 'Защищённое шифрование' : 'Decryption: none'}`,
      kind: 'xhttp' as const, editable: true,
    })),
  ]
  const mapped = new Set(rows.map(entry => entry.name))
  for (const name of knownNames) {
    if (!mapped.has(name)) rows.push({
      name, protocol: 'Другой native inbound', address: '—',
      detail: 'Сохранён; для редактирования нужен совместимый адаптер', kind: 'other', editable: false,
    })
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}
