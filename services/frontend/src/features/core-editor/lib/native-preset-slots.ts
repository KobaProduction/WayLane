/** Native protected field metadata. Paths/field names are safe, values are not.
 * Backend discovers existing positions from encrypted native JSON; the client
 * must never invent a slot or infer a secret from a redacted response. */
export type NativePresetValueShape = 'string' | 'object' | 'array' | 'number' | 'boolean' | 'null' | 'unknown'
export type NativeWireGuardPeerPresetField = 'wg.peer_public_key' | 'wg.pre_shared_key'
export type NativePresetSlot = {
  pointer: string
  field: string
  shape: Exclude<NativePresetValueShape, 'unknown'>
  path_name: string | null
  hop_index: number | null
  peer_index?: number
  portable_only?: boolean
  target_index?: number
  target_kind?: 'tls' | 'reality'
}
export type NativePresetTarget = {
  pointer?: string
  index: number
  name: string
  kind: 'listener' | 'egress' | 'pem'
  slots?: NativePresetSlot[]
}

export type NativePresetIntent = {
  name: string
  kind: NativePresetTarget['kind']
  field?: string | null
  pathName?: string | null
  hopIndex?: number | null
  targetIndex?: number
  peerIndex?: number | null
  legacyFieldPath?: string | null
}

export function matchNativePresetTarget(targets: readonly NativePresetTarget[], intent: NativePresetIntent) {
  return targets.find(target => target.name === intent.name && target.kind === intent.kind)
}

export function matchNativePresetSlot(target: NativePresetTarget, intent: NativePresetIntent) {
  if (intent.legacyFieldPath) {
    return target.slots?.find(slot => slot.pointer === (target.pointer ?? '/' + target.index) + intent.legacyFieldPath)
  }
  return target.slots?.find(slot => slot.field === intent.field &&
    slot.path_name === (intent.pathName ?? null) && slot.hop_index === (intent.hopIndex ?? null) &&
    slot.peer_index === (intent.peerIndex ?? undefined) &&
    (intent.targetIndex === undefined || slot.target_index === intent.targetIndex))
}

export function slotSupportsPlacement(slot: NativePresetSlot, mode: 'replace' | 'merge' | 'concat'): boolean {
  return mode === 'replace' || (mode === 'merge' && slot.shape === 'object') ||
    (mode === 'concat' && slot.shape === 'array')
}

export function presetSlotModes(slot?: NativePresetSlot) {
  if (slot?.field === 'tls.certificate_pair' || slot?.field === 'reality.material') return ['merge'] as const
  if (!slot || slot.portable_only) return ['replace'] as const
  return (['replace', 'merge', 'concat'] as const).filter(mode => slotSupportsPlacement(slot, mode))
}

export function presetSlotLabel(slot: NativePresetSlot, tr: (key: string, values?: Record<string, number>) => string) {
  const parts = [tr('presetField_' + slot.field.replace(/\./g, '_'))]
  const account = /\/protocol\/users\/(\d+)\/(?:username|password)$/.exec(slot.pointer)
  if (account) parts.push('#' + (Number(account[1]) + 1))
  if (slot.path_name) parts.push(slot.path_name, tr('egressHop', { number: (slot.hop_index ?? 0) + 1 }))
  if (slot.peer_index != null) parts.push(tr('wgPeerNumber', { number: slot.peer_index + 1 }))
  if (slot.target_kind) parts.push(slot.target_kind.toUpperCase() + ' #' + ((slot.target_index ?? 0) + 1))
  return parts.join(' · ')
}
