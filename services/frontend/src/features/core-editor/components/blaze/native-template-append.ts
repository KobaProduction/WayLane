/** Native protected document templates reuse the pre-existing Node editor shapes. */
import { nativeTemplateEntries, type NativeTemplateType } from '@/features/nodes/components/native-editor-templates'

type NativeEntry = Record<string, unknown>

export function parsedNativeAdditions(value: string): NativeEntry[] | null {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 3 || parsed.some(item => !item || typeof item !== 'object' || Array.isArray(item))) return null
    return parsed as NativeEntry[]
  } catch { return null }
}

export function containsUnresolvedTemplate(value: unknown): boolean {
  if (typeof value === 'string') return value.startsWith('REPLACE_WITH_') || value.includes('%preset:') || value.includes('%{preset:')
  if (Array.isArray(value)) return value.some(containsUnresolvedTemplate)
  if (value && typeof value === 'object') return Object.values(value).some(containsUnresolvedTemplate)
  return false
}

/** Only 1–3 new native entries can be appended in one revision-protected commit. */
export function addNativeTemplate(draft: NativeEntry[], template: NativeTemplateType): NativeEntry[] | null {
  const added = nativeTemplateEntries(template, draft)
  return draft.length + added.length > 3 ? null : [...draft, ...added]
}


/** Full replacement must be explicitly provided: never reconstruct private keys from a redacted GET. */
export function parsedNativeReplacement(value: string): NativeEntry | null {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) return null
    return parsed as NativeEntry
  } catch { return null }
}


export type NativeIdentityKind = 'listener' | 'group'

/** Reuse single-entry templates from the existing protected Node-native editor.
 * Multi-entry samples (e.g. Hysteria+PEMs) cannot replace one sealed entry. */
export const NATIVE_REPLACEMENT_TEMPLATES: Readonly<Record<NativeIdentityKind, readonly NativeTemplateType[]>> = {
  listener: ['wireguard-server', 'amneziawg-server', 'reality-server'],
  group: ['wireguard-client', 'amneziawg-client', 'round-robin', 'selector', 'url-test', 'multi-hop'],
}

export function nativeReplacementIdentityMatches(
  candidate: NativeEntry | null, kind: NativeIdentityKind, target: string,
): boolean {
  if (!candidate || !target) return false
  const key = kind === 'listener' ? 'name' : 'client_group'
  const forbidden = kind === 'listener' ? 'client_group' : 'name'
  return candidate[key] === target && !(forbidden in candidate)
}

/** Generate a fresh JSON sample with the exact existing identity and new secret placeholders.
 * Never derive new material from an incomplete/redacted persisted projection. */
export function nativeReplacementExample(
  kind: NativeIdentityKind, target: string, template: NativeTemplateType,
): NativeEntry | null {
  if (!NATIVE_REPLACEMENT_TEMPLATES[kind].includes(template) || !target) return null
  const sample = nativeTemplateEntries(template, [])
  if (sample.length !== 1) return null
  const key = kind === 'listener' ? 'name' : 'client_group'
  return { ...sample[0], [key]: target }
}
