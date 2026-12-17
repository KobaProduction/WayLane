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

type Changes = Record<string, unknown>
type Field = [name: string, value: string, validate: (value: string) => boolean, convert?: (value: string) => unknown]

function collectOptionalFields(changes: Changes, fields: Field[]): boolean {
  for (const [name, raw, validate, convert] of fields) {
    const value = raw.trim()
    if (!value) continue
    if (!validate(value)) return false
    changes[name] = convert ? convert(value) : value
  }
  return true
}

function applyAmneziaPatch(changes: Changes, draft: NativeEgressHopPatchDraft) {
  if (draft.amneziaMode === 'clear') changes.clear_amnezia = true
  if (draft.amneziaMode !== 'replace') return true
  const amnezia = nativeWgObfuscation({ awg: true, amnezia: draft.amnezia })
  if (!amnezia) return false
  changes.amnezia = amnezia
  return true
}

function applyPeerKeyClear(changes: Changes, clear: boolean) {
  if (!clear) return true
  if (changes.pre_shared_key) return false
  changes.clear_pre_shared_key = true
  return true
}

function applyWireGuardPatch(changes: Changes, draft: NativeEgressHopPatchDraft) {
  const valid = collectOptionalFields(changes, [
    ['private_key', draft.privateKey, nativeWireGuardKey],
    ['peer_public_key', draft.peerPublicKey, nativeWireGuardKey],
    ['pre_shared_key', draft.preSharedKey, nativeWireGuardKey],
    ['tunnel_address', draft.tunnelAddress, value => nativeWireGuardCidr(value, false)],
    ['allowed_ip', draft.allowedIp, value => nativeWireGuardCidr(value, true)],
    ['mtu', draft.mtu, value => integer(value, 576, 9000), Number],
    ['keepalive', draft.keepalive, value => integer(value, 0, 600), Number],
  ])
  return valid && applyPeerKeyClear(changes, draft.clearPreSharedKey) && applyAmneziaPatch(changes, draft)
}

function applyRealityPatch(changes: Changes, draft: NativeEgressHopPatchDraft) {
  return collectOptionalFields(changes, [
    ['public_key', draft.realityPublicKey, realityPrivateKey],
    ['sni', draft.realitySni, sni],
    ['user_id', draft.realityUserId, uuid4],
  ])
}

/** No nulls, incomplete credentials or default parameters are sent. */
export function nativeEgressHopChanges(protocol: NativeEgressProtocol, draft: NativeEgressHopPatchDraft): Changes | null {
  const changes: Changes = {}
  if (!collectOptionalFields(changes, [['endpoint', draft.endpoint, validEgressEndpoint]])) return null
  const valid = protocol === 'wireguard' ? applyWireGuardPatch(changes, draft) : applyRealityPatch(changes, draft)
  return valid && Object.keys(changes).length ? changes : null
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
