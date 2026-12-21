/** Native egress draft models and validators, reusing protected shared primitives. */
import {
  initialObfuscation, nativeWgObfuscation,
  nativeWireGuardCidr, nativeWireGuardKey,
  type NativeAwgField,
} from './native-wireguard-fields'
import { realityPrivateKey } from '../../model/blaze/native-reality-fields'
import type { BlazeEgressChange, BlazeEgressHopPayload } from '../../lib/blaze-document-draft'

export type NativeEgressProtocol = 'wireguard' | 'reality'
export type EgressHopDraft = {
  id: string
  protocol: NativeEgressProtocol
  endpoint: string
  privateKey: string
  peerPublicKey: string
  preSharedKey: string
  address: string
  allowedIp: string
  mtu: string
  keepalive: string
  awg: boolean
  amnezia: Record<NativeAwgField, string>
  realityPublicKey: string
  realitySni: string
  realityUserId: string
}
export type NativeEgressDraft = { name: string; pathName: string; hops: EgressHopDraft[] }

export function newEgressHop(protocol: NativeEgressProtocol, awg = false): EgressHopDraft {
  return {
    id: crypto.randomUUID(), protocol,
    endpoint: protocol === 'wireguard' ? 'vpn.example.org:51820' : 'edge.example.org:443',
    privateKey: '', peerPublicKey: '', preSharedKey: '', address: '10.77.0.2/32',
    allowedIp: '0.0.0.0/0', mtu: '1408', keepalive: '25', awg,
    amnezia: initialObfuscation(), realityPublicKey: '', realitySni: 'edge.example.org',
    realityUserId: '',
  }
}

export function switchEgressProtocol(hop: EgressHopDraft, protocol: NativeEgressProtocol, awg: boolean): EgressHopDraft {
  if (hop.protocol === protocol) return { ...hop, awg: protocol === 'wireguard' && awg }
  return { ...newEgressHop(protocol, awg), id: hop.id }
}

const validLabel = (label: string): boolean => label.length > 0 && label.length <= 128
  && label.trim() === label && !label.startsWith('waylane-')
  && !/[\s\x00-\x1f\x7f]/.test(label)
const ipv4 = (value: string): boolean => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)
  && value.split('.').every(part => Number(part) <= 255 && String(Number(part)) === part)
const dnsPart = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const dns = (value: string): boolean => value.length <= 253 && value.includes('.')
  && value.split('.').every(label => dnsPart.test(label))
export const validEgressEndpoint = (value: string): boolean => {
  const match = /^(\[[0-9a-fA-F:]+\]|[^\s:\/]+):(\d{1,5})$/.exec(value)
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return false
  if (/^[0-9.]+$/.test(match[1])) return ipv4(match[1])
  if (match[1].startsWith('[')) {
    try {
      // The URL parser validates compressed IPv6 rather than merely its character set.
      return new URL(`http://${match[1]}:${match[2]}/`).hostname.startsWith('[')
    } catch { return false }
  }
  return dns(match[1])
}
const integer = (value: string, min: number, max: number): boolean => /^\d+$/.test(value)
  && Number.isSafeInteger(Number(value)) && Number(value) >= min && Number(value) <= max
const uuid4 = (value: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)

type RealityPayload = Extract<BlazeEgressHopPayload, { protocol: 'reality' }>

function realityPayload(hop: EgressHopDraft): RealityPayload {
  return { protocol: 'reality', endpoint: hop.endpoint,
    public_key: hop.realityPublicKey, sni: hop.realitySni, user_id: hop.realityUserId }
}

function validReality(hop: RealityPayload) {
  return realityPrivateKey(hop.public_key) && dns(hop.sni) && uuid4(hop.user_id)
}

export function realityOutbound(name: string, hop: RealityPayload): BlazeEgressChange | null {
  if (!validLabel(name) || !validEgressEndpoint(hop.endpoint) || !validReality(hop)) return null
  return { operation: 'egress_group_create', name, path_name: name, hops: [hop] }
}

export function validEgressHop(hop: EgressHopDraft): boolean {
  if (!validEgressEndpoint(hop.endpoint)) return false
  if (hop.protocol === 'wireguard') {
    return nativeWireGuardKey(hop.privateKey) && nativeWireGuardKey(hop.peerPublicKey)
      && (!hop.preSharedKey || nativeWireGuardKey(hop.preSharedKey))
      && nativeWireGuardCidr(hop.address, false) && nativeWireGuardCidr(hop.allowedIp, true)
      && integer(hop.mtu, 576, 9000) && integer(hop.keepalive, 0, 600)
      && nativeWgObfuscation(hop) !== undefined
  }
  return hop.protocol === 'reality' && validReality(realityPayload(hop))
}

export function validNativeEgressDraft(draft: NativeEgressDraft, existingGroup: boolean): boolean {
  return (existingGroup || validLabel(draft.name)) && validLabel(draft.pathName)
    && draft.hops.length >= 1 && draft.hops.length <= 3 && draft.hops.every(validEgressHop)
}

export function egressHopPayload(hop: EgressHopDraft): BlazeEgressHopPayload {
  if (hop.protocol === 'wireguard') {
    return {
      protocol: 'wireguard' as const, endpoint: hop.endpoint,
      private_key: hop.privateKey, peer_public_key: hop.peerPublicKey,
      ...(hop.preSharedKey ? { pre_shared_key: hop.preSharedKey } : {}),
      address: hop.address, allowed_ip: hop.allowedIp,
      mtu: Number(hop.mtu), keepalive: Number(hop.keepalive),
      amnezia: nativeWgObfuscation(hop) ?? null,
    }
  }
  return realityPayload(hop)
}
