/** Native REALITY/VLESS typed fields; unexported protected material is never rehydrated. */
import type { RealityListener } from '../../model/blaze/runtime-snapshots'

export type NativeRealityDraft = {
  name: string
  bindHost: string
  port: string
  sni: string
  destination: string
  privateKey: string
  publicKey: string
  shortId: string
  managed: boolean
  vlessUserId: string
}

export function initialNativeRealityDraft(item: RealityListener | 'new'): NativeRealityDraft {
  return item === 'new'
    ? { name: '', bindHost: '0.0.0.0', port: '29443', sni: 'edge.example.org',
        destination: 'edge.example.org:443', privateKey: '', publicKey: '',
        shortId: '', managed: true, vlessUserId: '' }
    : { name: item.name, bindHost: item.bind_host, port: String(item.port),
        managed: !!item.managed_users, sni: '', destination: '', privateKey: '', publicKey: '', shortId: '', vlessUserId: '' }
}

const dnsPart = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const realityDns = (value: string): boolean =>
  value.length <= 253 && value.includes('.') && value.split('.').every(part => dnsPart.test(part))
export const realityPort = (value: string, min: number): boolean =>
  /^\d+$/.test(value) && Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= 65535
const host = (value: string): boolean =>
  /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) && value.split('.').every(part => Number(part) <= 255 && String(Number(part)) === part)
export const realityPrivateKey = (value: string): boolean => {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return false
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '=')
    return binary.length === 32 && btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '') === value
  } catch { return false }
}
export const realityUserUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
export const realityDestination = (value: string): boolean => {
  const parts = value.split(':')
  return parts.length === 2 && realityDns(parts[0]) && realityPort(parts[1], 1)
}
export const realityShortId = (value: string): boolean => /^(?:[0-9a-f]{2}){1,8}$/.test(value)

export function validNativeRealityDraft(draft: NativeRealityDraft, isNew: boolean): boolean {
  if (!draft.name || draft.name.startsWith('waylane-') || draft.name.length > 128 || /\s/.test(draft.name)) return false
  if (!host(draft.bindHost) || !realityPort(draft.port, 1024)) return false
  if (draft.managed && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(draft.name)) return false
  if (!isNew) return true
  return realityDns(draft.sni) && realityDestination(draft.destination)
    && realityPrivateKey(draft.privateKey) && realityShortId(draft.shortId)
    && (draft.managed || realityUserUuid(draft.vlessUserId))
}

type NativeRealityBaseRequest = { bind_host: string; port: number; managed_users?: boolean }
type NativeRealityCreateRequest = NativeRealityBaseRequest & {
  name: string; sni: string; destination: string; private_key: string; short_id: string; vless_user_id?: string,
}

export function nativeRealityRequest(draft: NativeRealityDraft, isNew: true): NativeRealityCreateRequest
export function nativeRealityRequest(draft: NativeRealityDraft, isNew: false): NativeRealityBaseRequest
export function nativeRealityRequest(draft: NativeRealityDraft, isNew: boolean):
  NativeRealityCreateRequest | NativeRealityBaseRequest {
  const basic = { bind_host: draft.bindHost, port: Number(draft.port), ...(draft.managed && { managed_users: true }) }
  return isNew ? { ...basic, name: draft.name, sni: draft.sni, destination: draft.destination,
    private_key: draft.privateKey, short_id: draft.shortId, ...(!draft.managed && { vless_user_id: draft.vlessUserId }) } : basic
}
