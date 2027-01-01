import type { NativeWireGuardPeerPresetField } from '../../lib/native-preset-slots'

export type RealityPresetSlot = 'reality.private_key' | 'reality.short_ids' | 'reality.material'

type ProxyField = 'username' | 'password'
export type ProxyPresetPath = `/protocol/${ProxyField}` | `/protocol/users/${number}/${ProxyField}`

export function inboundPresetPath(value: string | null) {
  return value && /^\/protocol\/(?:private_key|(?:users\/\d+\/)?(?:username|password))$/.test(value) ? value : null
}

export type BlazePresetIntent =
  | { kind: 'listener-reality'; target: string; index: number; slot: RealityPresetSlot }
  | { kind: 'inbound-secret'; target: string; field: ProxyPresetPath | '/protocol/private_key' }
  | { kind: 'listener-peer'; target: string; peer: number; slot: NativeWireGuardPeerPresetField }
  | { kind: 'listener-tls'; target: string }
  | { kind: 'egress-hop'; target: string; path: string; hop: number; slot: 'wg.private_key' | 'reality.public_key' }

const sectionKeys = ['template', 'presetTarget', 'presetField', 'presetKind', 'presetPath', 'presetHop', 'presetSlot', 'presetPeer', 'presetIndex']

export function blazeSectionQuery(previous: URLSearchParams, next: string) {
  const query = new URLSearchParams(previous)
  if (next === 'inbounds') query.delete('tab')
  else query.set('tab', next)
  for (const key of sectionKeys) query.delete(key)
  return query
}

function presetParameters(intent: BlazePresetIntent): Record<string, string> {
  switch (intent.kind) {
    case 'inbound-secret':
      return { presetField: intent.field }
    case 'listener-reality':
      return { presetKind: 'listener', presetSlot: intent.slot, presetIndex: String(intent.index) }
    case 'listener-peer':
      return { presetKind: 'listener', presetSlot: intent.slot, presetPeer: String(intent.peer) }
    case 'listener-tls':
      return { presetKind: 'listener', presetSlot: 'tls.certificate_pair' }
    case 'egress-hop':
      return { presetKind: 'egress', presetPath: intent.path, presetHop: String(intent.hop), presetSlot: intent.slot }
  }
}

export function blazePresetQuery(previous: URLSearchParams, intent: BlazePresetIntent) {
  const query = blazeSectionQuery(previous, 'presets')
  query.set('presetTarget', intent.target)
  for (const [name, value] of Object.entries(presetParameters(intent))) query.set(name, value)
  return query
}
