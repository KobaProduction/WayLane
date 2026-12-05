import type { CoreResponse } from '@/service/api'

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonicalJson(item)]))
  }
  return value
}

/** Fingerprint the entire editable server document, not only its config JSON.
 * This is a local conflict check, not an atomic server revision/CAS contract.
 */
export function coreServerFingerprint(core: CoreResponse): string {
  return JSON.stringify([core.id, core.name, core.type ?? null,
    [...(core.fallbacks_inbound_tags ?? [])].sort(),
    [...(core.exclude_inbound_tags ?? [])].sort(), canonicalJson(core.config)])
}

export function classifyCoreRefetch(baseline: string | null, incoming: string, dirty: boolean): 'unchanged' | 'rehydrate' | 'conflict' {
  if (baseline === incoming) return 'unchanged'
  return dirty ? 'conflict' : 'rehydrate'
}

export function shouldBlockCoreNavigation(currentPath: string, nextPath: string, dirty: boolean, saving: boolean): boolean {
  return currentPath !== nextPath && (dirty || saving)
}
