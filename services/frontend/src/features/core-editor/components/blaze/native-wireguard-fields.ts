/** Native WireGuard/AWG server editor inputs; never rehydrate private material. */

export const NATIVE_AWG_31 = { version: '3.1' as const, s1: 12, s2: 24, h1: 101, h2: 201, h3: 301, h4: 401 }
export const NATIVE_AWG_NUMBER_FIELDS = ['s1', 's2', 'h1', 'h2', 'h3', 'h4'] as const
export type NativeAwgField = typeof NATIVE_AWG_NUMBER_FIELDS[number]
export type NativeAwg = typeof NATIVE_AWG_31
export type WireGuardListener = {
  name: string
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
  editable: boolean
  peers: NativeWireGuardPeer[]
}

export type NativeWgDraft = {
  name: string
  bindHost: string
  port: string
  mtu: string
  tunnelAddress: string
  privateKey: string
  peerPublicKey: string
  peerAllowedIp: string
  peerPresharedKey: string
  awg: boolean
  amnezia: Record<NativeAwgField, string>
}

const obfs = (values?: NativeAwg | null): Record<NativeAwgField, string> => ({
  s1: String(values?.s1 ?? NATIVE_AWG_31.s1), s2: String(values?.s2 ?? NATIVE_AWG_31.s2),
  h1: String(values?.h1 ?? NATIVE_AWG_31.h1), h2: String(values?.h2 ?? NATIVE_AWG_31.h2),
  h3: String(values?.h3 ?? NATIVE_AWG_31.h3), h4: String(values?.h4 ?? NATIVE_AWG_31.h4),
})

export function initialNativeWgDraft(item: WireGuardListener | 'new', awg = false): NativeWgDraft {
  if (item === 'new') return {
    name: '', bindHost: '0.0.0.0', port: '51820', mtu: '1408', tunnelAddress: '10.77.0.1/24',
    privateKey: '', peerPublicKey: '', peerAllowedIp: '10.77.0.2/32', peerPresharedKey: '', awg,
    amnezia: obfs(),
  }
  return {
    name: item.name, bindHost: item.bind_host, port: String(item.port), mtu: String(item.mtu),
    tunnelAddress: '', privateKey: '', peerPublicKey: '', peerAllowedIp: '', peerPresharedKey: '',
    awg: !!item.amnezia, amnezia: obfs(item.amnezia),
  }
}

export function nativeWireGuardKey(value: string): boolean {
  return /^(?:[A-Za-z0-9+/]{43}=)$/.test(value) && (() => {
    try {
      const decoded = atob(value)
      return decoded.length === 32 && btoa(decoded) === value
    } catch { return false }
  })()
}

function number(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null
}

export function nativeWgObfuscation(draft: Pick<NativeWgDraft, 'awg' | 'amnezia'>): NativeAwg | null | undefined {
  if (!draft.awg) return null
  const values = NATIVE_AWG_NUMBER_FIELDS.map(key => number(draft.amnezia[key], key.startsWith('h') ? 1 : 0,
    key.startsWith('h') ? 4294967295 : 1024))
  if (values.some(value => value === null)) return undefined
  const [s1, s2, h1, h2, h3, h4] = values as number[]
  if (new Set([h1, h2, h3, h4]).size !== 4) return undefined
  return { version: '3.1', s1, s2, h1, h2, h3, h4 }
}

/** Native single-peer visual form uses canonical IPv4 CIDR; JSON mode covers IPv6. */
export function nativeWireGuardCidr(value: string, networkOnly: boolean): boolean {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(value)
  if (!match) return false
  const parts = match[1].split('.')
  if (parts.some(part => Number(part) > 255 || String(Number(part)) !== part)) return false
  const bits = Number(match[2])
  if (bits < 0 || bits > 32 || String(bits) !== match[2]) return false
  if (!networkOnly) return true
  const address = parts.reduce((result, part) => ((result << 8) | Number(part)) >>> 0, 0)
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return (address & mask) >>> 0 === address
}

export function nativeWgDraftValid(draft: NativeWgDraft, isNew: boolean): boolean {
  if (!draft.name || draft.name.startsWith('waylane-') || draft.name.length > 128 || /\s/.test(draft.name)) return false
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(draft.bindHost) || draft.bindHost.split('.').some(segment => Number(segment) > 255)) return false
  if (number(draft.port, 1024, 65535) === null || number(draft.mtu, 576, 9000) === null) return false
  if (nativeWgObfuscation(draft) === undefined) return false
  if (isNew && draft.peerPresharedKey && !nativeWireGuardKey(draft.peerPresharedKey)) return false
  return !isNew || (nativeWireGuardKey(draft.privateKey) && nativeWireGuardKey(draft.peerPublicKey) &&
    nativeWireGuardCidr(draft.tunnelAddress, false) && nativeWireGuardCidr(draft.peerAllowedIp, true))
}

type NativeWgBaseRequest = {
  bind_host: string; port: number; mtu: number; amnezia: NativeAwg | null,
}
type NativeWgCreateRequest = NativeWgBaseRequest & {
  name: string; private_key: string; address: string; peer_public_key: string;
  peer_allowed_ip: string; peer_pre_shared_key?: string,
}

export function nativeWgRequest(draft: NativeWgDraft, isNew: true): NativeWgCreateRequest
export function nativeWgRequest(draft: NativeWgDraft, isNew: false): NativeWgBaseRequest
export function nativeWgRequest(draft: NativeWgDraft, isNew: boolean):
  NativeWgCreateRequest | NativeWgBaseRequest {
  const base = {
    bind_host: draft.bindHost, port: Number(draft.port), mtu: Number(draft.mtu),
    amnezia: nativeWgObfuscation(draft) ?? null,
  }
  return isNew ? { ...base, name: draft.name, private_key: draft.privateKey,
    address: draft.tunnelAddress, peer_public_key: draft.peerPublicKey, peer_allowed_ip: draft.peerAllowedIp,
    ...(draft.peerPresharedKey ? { peer_pre_shared_key: draft.peerPresharedKey } : {}),
  } : base
}
