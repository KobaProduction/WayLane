import type { NativeAwg, UdpListener, WireGuardListener } from '../../model/blaze/runtime-snapshots'

/** Native WireGuard/AWG server editor inputs; never rehydrate private material. */

export const NATIVE_AWG_31 = { version: '3.1' as const, s1: 12, s2: 24, h1: 101, h2: 201, h3: 301, h4: 401 }
export const NATIVE_AWG_NUMBER_FIELDS = ['s1', 's2', 'h1', 'h2', 'h3', 'h4'] as const
export type NativeAwgField = typeof NATIVE_AWG_NUMBER_FIELDS[number]

export type NativeWgDraft = {
  name: string
  bindHost: string
  port: string
  mtu: string
  tunnelAddress: string
  privateKey: string
  manualPeer: boolean
  peerPublicKey: string
  peerAllowedIp: string
  peerPresharedKey: string
  awg: boolean
  amnezia: Record<NativeAwgField, string>
}

export const initialObfuscation = (values?: NativeAwg | null): Record<NativeAwgField, string> => ({
  s1: String(values?.s1 ?? NATIVE_AWG_31.s1), s2: String(values?.s2 ?? NATIVE_AWG_31.s2),
  h1: String(values?.h1 ?? NATIVE_AWG_31.h1), h2: String(values?.h2 ?? NATIVE_AWG_31.h2),
  h3: String(values?.h3 ?? NATIVE_AWG_31.h3), h4: String(values?.h4 ?? NATIVE_AWG_31.h4),
})

function overlapsAddress(candidate: string, address: string): boolean {
  if (!nativeWireGuardCidr(candidate, false) || !nativeWireGuardCidr(address, false)) return false
  const prefix = Math.min(Number(candidate.split('/')[1]), Number(address.split('/')[1]))
  return prefix === 0 || (ipv4Number(candidate) >>> (32 - prefix)) === (ipv4Number(address) >>> (32 - prefix))
}

function ipv4Number(cidr: string): number {
  return cidr.split('/')[0].split('.').reduce((result, part) => result * 256 + Number(part), 0)
}

function tunnelConflict(candidate: string, listeners: WireGuardListener[]) {
  return listeners.find(item => [...(item.addresses ?? []), ...(item.routes ?? [])]
    .some(address => overlapsAddress(candidate, address)))
}

export function peerRouteConflict(ip: string, index: number | null, current: WireGuardListener, listeners: WireGuardListener[]) {
  const other = tunnelConflict(ip, listeners.filter(listener => listener.name !== current.name))
  if (other) return { message: 'wgPoolConflict', name: other.name }
  if (current.routes?.some((route, i) => i !== index && overlapsAddress(ip, route))) {
    return { message: 'wgRouteConflict', name: current.name }
  }
  if (!ip.endsWith('/32') && current.addresses?.some(addr => overlapsAddress(ip, addr))) {
    return { message: 'wgPoolConflict', name: current.name }
  }
  if (ip.endsWith('/32') && current.addresses?.some(addr => ip.split('/')[0] === addr.split('/')[0])) {
    return { message: 'wgPeerConflict', name: current.name }
  }
}

export function nativeWgConflict(draft: NativeWgDraft, current: WireGuardListener | 'new', listeners: WireGuardListener[], udp: UdpListener[] = []) {
  const others = listeners.filter(listener => current === 'new' || listener.name !== current.name)
  const port = [...others, ...udp].find(listener =>
    (current === 'new' || listener.name !== current.name) && listener.port === Number(draft.port))
  if (port) return { message: 'wgPortConflict', name: port.name }
  if (current !== 'new') return
  const pool = tunnelConflict(draft.tunnelAddress, others)
  if (pool) return { message: 'wgPoolConflict', name: pool.name }
  if (!draft.manualPeer) return
  const route = tunnelConflict(draft.peerAllowedIp, others)
  if (route) return { message: 'wgPoolConflict', name: route.name }
  if (!draft.peerAllowedIp.endsWith('/32') && overlapsAddress(draft.peerAllowedIp, draft.tunnelAddress)) {
    return { message: 'wgPoolConflict', name: draft.name }
  }
  if (draft.peerAllowedIp.endsWith('/32') && draft.peerAllowedIp.split('/')[0] === draft.tunnelAddress.split('/')[0]) {
    return { message: 'wgPeerConflict', name: draft.name }
  }
}

function nextTunnel(listeners: WireGuardListener[]) {
  for (let index = 0; index < 256; index++) {
    const prefix = `10.${(77 + index) % 256}.0`
    const tunnelAddress = `${prefix}.1/16`
    if (!tunnelConflict(tunnelAddress, listeners)) return { tunnelAddress, peerAllowedIp: `${prefix}.2/32` }
  }
  return { tunnelAddress: '', peerAllowedIp: '' }
}

export function initialNativeWgDraft(item: WireGuardListener | 'new', awg = false, listeners: WireGuardListener[] = [], udp: UdpListener[] = []): NativeWgDraft {
  if (item === 'new') {
    let port = 51820
    const occupied = new Set([...listeners, ...udp].map(item => item.port))
    while (occupied.has(port)) port++
    return {
      name: '', bindHost: '0.0.0.0', port: String(port), mtu: '1408', ...nextTunnel(listeners),
      privateKey: '', manualPeer: false, peerPublicKey: '', peerPresharedKey: '', awg, amnezia: initialObfuscation(),
    }
  }
  return {
    name: item.name, bindHost: item.bind_host, port: String(item.port), mtu: String(item.mtu),
    tunnelAddress: '', privateKey: '', manualPeer: false, peerPublicKey: '', peerAllowedIp: '', peerPresharedKey: '',
    awg: !!item.amnezia, amnezia: initialObfuscation(item.amnezia),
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
  const address = ipv4Number(value)
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return (address & mask) >>> 0 === address
}

export function nativeWgDraftValid(draft: NativeWgDraft, isNew: boolean): boolean {
  if (!draft.name || draft.name.startsWith('waylane-') || draft.name.length > 128 || /\s/.test(draft.name)) return false
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(draft.bindHost) || draft.bindHost.split('.').some(segment => Number(segment) > 255)) return false
  if (number(draft.port, 1024, 65535) === null || number(draft.mtu, 576, 9000) === null) return false
  if (nativeWgObfuscation(draft) === undefined) return false
  if (!isNew) return true
  if (!nativeWireGuardKey(draft.privateKey) || !nativeWireGuardCidr(draft.tunnelAddress, false)) return false
  if (!draft.manualPeer) return true
  return nativeWireGuardKey(draft.peerPublicKey) && nativeWireGuardCidr(draft.peerAllowedIp, true)
    && (!draft.peerPresharedKey || nativeWireGuardKey(draft.peerPresharedKey))
}

type NativeWgBaseRequest = {
  bind_host: string; port: number; mtu: number; amnezia: NativeAwg | null,
}
type NativeWgCreateRequest = NativeWgBaseRequest & {
  name: string; private_key: string; address: string; peer_public_key?: string;
  peer_allowed_ip?: string; peer_pre_shared_key?: string,
}

export function nativeWgRequest(draft: NativeWgDraft, isNew: true): NativeWgCreateRequest
export function nativeWgRequest(draft: NativeWgDraft, isNew: false): NativeWgBaseRequest
export function nativeWgRequest(draft: NativeWgDraft, isNew: boolean):
  NativeWgCreateRequest | NativeWgBaseRequest {
  const base = {
    bind_host: draft.bindHost, port: Number(draft.port), mtu: Number(draft.mtu),
    amnezia: nativeWgObfuscation(draft) ?? null,
  }
  if (!isNew) return base
  const server = { ...base, name: draft.name, private_key: draft.privateKey, address: draft.tunnelAddress }
  if (!draft.manualPeer) return server
  return { ...server, peer_public_key: draft.peerPublicKey, peer_allowed_ip: draft.peerAllowedIp,
    ...(draft.peerPresharedKey ? { peer_pre_shared_key: draft.peerPresharedKey } : {}),
  }
}
