/** Operator-managed VLESS packet-up listener. TLS ingress/publication is separate. */
export type XhttpDraft = {
  name: string
  bindHost: string
  port: string
  path: string
}

export const emptyXhttpDraft: XhttpDraft = { name: '', bindHost: '127.0.0.1', port: '', path: '/up' }

export function isPrivateXhttpBind(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some(part => !/^(?:0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) return false
  const [a, b] = parts.map(Number)
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

export function validManagedTag(name: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(name) && !name.startsWith('waylane-') && !name.startsWith('wl-inline-')
}

export function validXhttpDraft(draft: XhttpDraft, isNew: boolean): boolean {
  if (isNew && !validManagedTag(draft.name)) return false
  if (!isPrivateXhttpBind(draft.bindHost)) return false
  const port = Number(draft.port)
  if (!/^\d+$/.test(draft.port) || !Number.isInteger(port) || port < 1024 || port > 65535) return false
  return draft.path.length > 0 && draft.path.length <= 256 && draft.path.startsWith('/') &&
    !draft.path.includes('//') && ![...draft.path].some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) >= 127 || '?#'.includes(char))
}
