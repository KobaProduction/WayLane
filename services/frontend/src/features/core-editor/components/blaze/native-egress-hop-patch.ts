/** Write-only native egress edits. Empty form fields preserve encrypted values. */
import { NATIVE_AWG_31, nativeWgObfuscation, nativeWireGuardCidr, nativeWireGuardKey, type NativeAwgField } from './native-wireguard-fields'
import { validEgressEndpoint, type EgressHopDraft, type NativeEgressProtocol } from './native-egress-fields'
import { realityPrivateKey } from './native-reality-fields'

export type NativeEgressHopPatchDraft = {
  endpoint: string
  privateKey: string
  peerPublicKey: string
  preSharedKey: string
  clearPreSharedKey: boolean
  tunnelAddress: string
  allowedIp: string
  mtu: string
  keepalive: string
  amneziaMode: 'keep' | 'replace' | 'clear'
  amnezia: Record<NativeAwgField, string>
  realityPublicKey: string
  realitySni: string
  realityUserId: string
}

export const emptyEgressHopPatch = (): NativeEgressHopPatchDraft => ({
  endpoint: '', privateKey: '', peerPublicKey: '', preSharedKey: '',
  clearPreSharedKey: false, tunnelAddress: '', allowedIp: '', mtu: '', keepalive: '',
  amneziaMode: 'keep', amnezia: {
    s1: String(NATIVE_AWG_31.s1), s2: String(NATIVE_AWG_31.s2),
    h1: String(NATIVE_AWG_31.h1), h2: String(NATIVE_AWG_31.h2),
    h3: String(NATIVE_AWG_31.h3), h4: String(NATIVE_AWG_31.h4),
  },
  realityPublicKey: '', realitySni: '', realityUserId: '',
})

const integer = (value: string, min: number, max: number) => /^\d+$/.test(value) &&
  Number.isSafeInteger(Number(value)) && Number(value) >= min && Number(value) <= max
const sni = (value: string) => value.length <= 253 && value.includes('.') && value.split('.').every(
  item => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(item))
const uuid4 = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)

/** No nulls, incomplete credentials or default parameters are sent. */
export function nativeEgressHopChanges(protocol: NativeEgressProtocol, draft: NativeEgressHopPatchDraft): Record<string, unknown> | null {
  const changes: Record<string, unknown> = {}
  const endpoint = draft.endpoint.trim()
  if (endpoint) {
    if (!validEgressEndpoint(endpoint)) return null
    changes.endpoint = endpoint
  }
  if (protocol === 'wireguard') {
    const keys = [
      ['private_key', draft.privateKey], ['peer_public_key', draft.peerPublicKey],
      ['pre_shared_key', draft.preSharedKey],
    ] as const
    for (const [key, raw] of keys) {
      const value = raw.trim()
      if (!value) continue
      if (!nativeWireGuardKey(value)) return null
      changes[key] = value
    }
    if (draft.clearPreSharedKey) {
      if (changes.pre_shared_key) return null
      changes.clear_pre_shared_key = true
    }
    for (const [key, raw, allowRoute] of [
      ['tunnel_address', draft.tunnelAddress, false],
      ['allowed_ip', draft.allowedIp, true],
    ] as const) {
      const value = raw.trim()
      if (!value) continue
      if (!nativeWireGuardCidr(value, allowRoute)) return null
      changes[key] = value
    }
    for (const [key, raw, minimum, maximum] of [
      ['mtu', draft.mtu, 576, 9000], ['keepalive', draft.keepalive, 0, 600],
    ] as const) {
      const value = raw.trim()
      if (!value) continue
      if (!integer(value, minimum, maximum)) return null
      changes[key] = Number(value)
    }
    if (draft.amneziaMode === 'replace') {
      const amnezia = nativeWgObfuscation({ awg: true, amnezia: draft.amnezia })
      if (!amnezia) return null
      changes.amnezia = amnezia
    } else if (draft.amneziaMode === 'clear') changes.clear_amnezia = true
  } else {
    const publicKey = draft.realityPublicKey.trim()
    if (publicKey) {
      if (!realityPrivateKey(publicKey)) return null
      changes.public_key = publicKey
    }
    const hostname = draft.realitySni.trim()
    if (hostname) {
      if (!sni(hostname)) return null
      changes.sni = hostname
    }
    const userId = draft.realityUserId.trim()
    if (userId) {
      if (!uuid4(userId)) return null
      changes.user_id = userId
    }
  }
  return Object.keys(changes).length ? changes : null
}


/** A complete new hop is adapted to the same fields as a write-only patch.
 * These two modes share UI controls but never share secret hydration. */
export function newEgressHopFormValues(hop: EgressHopDraft): NativeEgressHopPatchDraft {
  return {
    endpoint: hop.endpoint,
    privateKey: hop.privateKey,
    peerPublicKey: hop.peerPublicKey,
    preSharedKey: hop.preSharedKey,
    clearPreSharedKey: false,
    tunnelAddress: hop.address,
    allowedIp: hop.allowedIp,
    mtu: hop.mtu,
    keepalive: hop.keepalive,
    amneziaMode: hop.awg ? 'replace' : 'keep',
    amnezia: hop.amnezia,
    realityPublicKey: hop.realityPublicKey,
    realitySni: hop.realitySni,
    realityUserId: hop.realityUserId,
  }
}

/** Update only the draft fields the user changed; protocol payload contracts
 * and full-create validation stay owned by the native egress adapter. */
export function updateNewEgressHop(
  hop: EgressHopDraft, changes: Partial<NativeEgressHopPatchDraft>,
): EgressHopDraft {
  return {
    ...hop,
    endpoint: changes.endpoint ?? hop.endpoint,
    privateKey: changes.privateKey ?? hop.privateKey,
    peerPublicKey: changes.peerPublicKey ?? hop.peerPublicKey,
    preSharedKey: changes.preSharedKey ?? hop.preSharedKey,
    address: changes.tunnelAddress ?? hop.address,
    allowedIp: changes.allowedIp ?? hop.allowedIp,
    mtu: changes.mtu ?? hop.mtu,
    keepalive: changes.keepalive ?? hop.keepalive,
    awg: changes.amneziaMode ? changes.amneziaMode === 'replace' : hop.awg,
    amnezia: changes.amnezia ?? hop.amnezia,
    realityPublicKey: changes.realityPublicKey ?? hop.realityPublicKey,
    realitySni: changes.realitySni ?? hop.realitySni,
    realityUserId: changes.realityUserId ?? hop.realityUserId,
  }
}
