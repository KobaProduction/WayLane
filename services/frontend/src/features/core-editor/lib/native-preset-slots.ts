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
    slot.peer_index === (intent.peerIndex ?? undefined))
}

export function slotSupportsPlacement(slot: NativePresetSlot, mode: 'replace' | 'merge' | 'concat'): boolean {
  return mode === 'replace' || (mode === 'merge' && slot.shape === 'object') ||
    (mode === 'concat' && slot.shape === 'array')
}

type PresetOutlineBinding = { target_pointer: string | null; insertion_mode: string; name: string }

function describeProtectedSlot(slot: NativePresetSlot, bindings: readonly PresetOutlineBinding[]) {
  return {
    pointer: slot.pointer,
    field: slot.field,
    type: slot.shape,
    ...(slot.peer_index !== undefined ? { peer_index: slot.peer_index } : {}),
    value: '[protected]',
    preset: bindings.find(bound => bound.target_pointer === slot.pointer)?.name ?? null,
  }
}

/** A structural JSON inventory, not a native configuration or editable secret.
 * The rendering intentionally has no original field values, endpoints or keys. */
export function protectedNativeJsonOutline(
  targets: readonly NativePresetTarget[], revision: number, bindings: readonly PresetOutlineBinding[],
) {
  return {
    document: 'WayLane native structure (redacted, read-only)',
    revision,
    entries: targets.map(entry => ({
      index: entry.index,
      kind: entry.kind,
      name: entry.name,
      protected_fields: (entry.slots ?? []).map(slot => describeProtectedSlot(slot, bindings)),
    })),
    note: 'This structural inventory omits native fields and cannot be applied to a Node.',
  }
}
