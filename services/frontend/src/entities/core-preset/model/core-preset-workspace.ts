export type CorePresetKind = 'reality' | 'vless' | 'routing'
export type CorePresetTab = 'catalog' | 'details' | 'editor' | 'bindings'

/** Compatibility is derived from the server-projected persisted Xray targets.
 * Never translate a native BlazeCore/WireGuard listener to an Xray inbound. */
export type CorePresetTarget = {
  core_id: number
  core_name: string
  revision?: number
  portable_routing?: { accepts_rules: boolean; outbound_tags: string[] }
  inbounds: Array<{ tag: string; protocol: string; security: string }>
}

type PortableRoutingPreset = { kind: CorePresetKind; reusable_source?: object; data: Record<string, unknown> }

export function portableRoutingBlocker(preset: PortableRoutingPreset | undefined, target: CorePresetTarget | undefined) {
  if (preset?.kind !== 'routing' || !preset.reusable_source || !target) return null
  const slot = target.portable_routing
  if (!slot?.accepts_rules) return 'portableRoutingUnmanaged'
  const routing = preset.data.routing as { rules?: { outboundTag?: string }[] } | undefined
  if (!routing?.rules?.every(rule => !!rule.outboundTag && slot.outbound_tags.includes(rule.outboundTag)))
    return 'portableRoutingOutbound'
  return null
}

export function compatibleCorePresetInbounds(
  kind: CorePresetKind,
  target: CorePresetTarget | undefined,
): Array<{ tag: string; protocol: string; security: string }> {
  if (!target) return []
  if (kind === 'routing') return [{ tag: '__routing__', protocol: 'routing', security: '' }]
  return (target.inbounds ?? []).filter(item => item.tag && (
    kind === 'vless' ? item.protocol === 'vless' : item.security === 'reality'
  ))
}

export function validCorePresetKind(value: string | null): CorePresetKind {
  return value === 'vless' || value === 'routing' ? value : 'reality'
}

export function validCorePresetTab(value: string | null): CorePresetTab {
  return value === 'details' || value === 'editor' || value === 'bindings' ? value : 'catalog'
}

export function newPresetFields(kind: CorePresetKind): Record<string, string> {
  return kind === 'reality'
    ? { private_key: '', public_key: '', short_ids: '', mldsa65_seed: '', mldsa65_verify: '' }
    : kind === 'vless'
      ? { decryption: '', encryption: '' }
      : { routing: '{\n  "domainStrategy": "AsIs",\n  "rules": []\n}' }
}

/** Secret inputs start empty, even for an existing preset whose public metadata is visible. */
export function safeExistingPresetFields(kind: CorePresetKind, publicData: Record<string, unknown>): Record<string, string> {
  const fresh = newPresetFields(kind)
  if (kind === 'routing' && publicData.routing && typeof publicData.routing === 'object') {
    fresh.routing = JSON.stringify(publicData.routing, null, 2)
  }
  return fresh
}

export function hasNewPresetMaterial(kind: CorePresetKind, fields: Record<string, string>): boolean {
  if (kind === 'reality') return Boolean(fields.private_key?.trim() && fields.short_ids?.trim())
  if (kind === 'vless') return Boolean(fields.decryption?.trim() && fields.encryption?.trim())
  try {
    const routing = JSON.parse(fields.routing || 'null')
    return routing !== null && typeof routing === 'object' && !Array.isArray(routing) && Array.isArray(routing.rules)
  } catch { return false }
}

export function presetPublicInfo(kind: CorePresetKind, data: Record<string, unknown>): Array<{ label: string; value: string }> {
  if (kind === 'reality') {
    return [
      { label: 'Публичный X25519', value: typeof data.publicKey === 'string' ? data.publicKey : '—' },
      { label: 'Short IDs', value: Array.isArray(data.shortIds) ? data.shortIds.join(', ') : '—' },
      { label: 'ML-DSA65 verify', value: typeof data.mldsa65Verify === 'string' ? data.mldsa65Verify : '—' },
    ]
  }
  if (kind === 'vless') return [{ label: 'VLESS Encryption (клиент)', value: typeof data.encryption === 'string' ? data.encryption : '—' }]
  return [{ label: 'Routing JSON (без приватных ключей)', value: JSON.stringify(data.routing ?? {}, null, 2) }]
}


/** Only warn when switching to another record/type would actually erase an edited draft. */
export function presetDraftChanged(
  kind: CorePresetKind,
  name: string,
  fields: Record<string, string>,
  selected?: { name: string; data: Record<string, unknown> },
): boolean {
  const initial = selected ? safeExistingPresetFields(kind, selected.data) : newPresetFields(kind)
  if (name !== (selected?.name ?? '')) return true
  return Object.keys(initial).some(key => (fields[key] ?? '') !== (initial[key] ?? ''))
}


export interface CorePresetBinding {
  id: string
  preset_id: string
  core_id: number
  kind: CorePresetKind
  inbound_tag: string
}

/** Applying a saved configuration affects its assigned Nodes, not one inbound. */
export function groupPresetBindings(bindings: readonly CorePresetBinding[]) {
  const groups = new Map<number, CorePresetBinding[]>()
  for (const binding of bindings) {
    const group = groups.get(binding.core_id) ?? []
    group.push(binding)
    groups.set(binding.core_id, group)
  }
  return [...groups].map(([coreId, items]) => ({ coreId, items }))
}

export function searchPresets<T extends { name: string }>(items: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase()
  return items.filter(item => item.name.toLowerCase().includes(needle))
}

/** A bind request replaces the existing owner for the exact kind/core/tag. */
export function findTargetBinding(bindings: readonly CorePresetBinding[], kind: CorePresetKind, coreId: number, tag: string) {
  return bindings.find(binding => binding.kind === kind && binding.core_id === coreId && binding.inbound_tag === tag)
}


export function presetRevisionConflict(
  baseline: { id: string; revision: number } | undefined,
  current: { id: string; revision: number } | undefined,
  dirty: boolean,
): boolean {
  return dirty && !!baseline && (!current || current.id !== baseline.id || current.revision !== baseline.revision)
}
