/** Native REALITY/VLESS typed fields; unexported protected material is never rehydrated. */
export type RealityListener = {
  name: string
  bind_host: string
  port: number
  target_count: number
  has_private_key: boolean
}

export type NativeRealityDraft = {
  name: string
  bindHost: string
  port: string
  sni: string
  destination: string
  privateKey: string
  publicKey: string
  shortId: string
  vlessUserId: string
}

export function initialNativeRealityDraft(item: RealityListener | 'new'): NativeRealityDraft {
  return item === 'new'
    ? { name: '', bindHost: '0.0.0.0', port: '29443', sni: 'edge.example.org',
        destination: 'edge.example.org:443', privateKey: '', publicKey: '',
        shortId: '', vlessUserId: '' }
    : { name: item.name, bindHost: item.bind_host, port: String(item.port),
        sni: '', destination: '', privateKey: '', publicKey: '', shortId: '', vlessUserId: '' }
}

const dnsPart = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const dns = (value: string): boolean => value.length <= 253 && value.includes('.') && value.split('.').every(part => dnsPart.test(part))
const port = (value: string, min: number): boolean => /^\d+$/.test(value) && Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= 65535
const host = (value: string): boolean => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) && value.split('.').every(part => Number(part) <= 255 && String(Number(part)) === part)
export const realityPrivateKey = (value: string): boolean => {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return false
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '=')
    return binary.length === 32 && btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '') === value
  } catch { return false }
}
const userUuid = (value: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)

export function validNativeRealityDraft(draft: NativeRealityDraft, isNew: boolean): boolean {
  if (!draft.name || draft.name.startsWith('waylane-') || draft.name.length > 128 || /\s/.test(draft.name)) return false
  if (!host(draft.bindHost) || !port(draft.port, 1024)) return false
  if (!isNew) return true
  const destinationParts = draft.destination.split(':')
  return dns(draft.sni) && destinationParts.length === 2 && dns(destinationParts[0]) && port(destinationParts[1], 1)
    && realityPrivateKey(draft.privateKey)
    && /^(?:[0-9a-f]{2}){1,8}$/.test(draft.shortId) && userUuid(draft.vlessUserId)
}

export function nativeRealityRequest(draft: NativeRealityDraft, isNew: boolean) {
  const basic = { bind_host: draft.bindHost, port: Number(draft.port) }
  return isNew ? { ...basic, name: draft.name, sni: draft.sni, destination: draft.destination,
    private_key: draft.privateKey, short_id: draft.shortId, vless_user_id: draft.vlessUserId } : basic
}
