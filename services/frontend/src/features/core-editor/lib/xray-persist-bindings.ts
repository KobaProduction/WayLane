import type { ManagedCorePresetBinding } from './xray-adapter'

export type BindingReadiness = 'checking' | 'unavailable' | 'ready'

/** Only a matching server-owned binding may suppress validation of an intentionally absent managed secret. */
export function verifiedBindings(data: unknown, coreId: number | null): ManagedCorePresetBinding[] {
  if (coreId === null || !Array.isArray(data)) return []
  return data.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return []
    const item = entry as Record<string, unknown>
    if (item.core_id !== coreId || typeof item.preset_id !== 'string' || typeof item.inbound_tag !== 'string' ||
        (item.kind !== 'reality' && item.kind !== 'vless' && item.kind !== 'routing')) return []
    return [{ kind: item.kind, preset_id: item.preset_id, inbound_tag: item.inbound_tag }]
  })
}


export function bindingReadiness(
  coreId: number | null,
  query: { isPending: boolean; isFetching: boolean; isError: boolean; data: unknown },
): BindingReadiness {
  if (coreId === null) return 'ready'
  if (query.isPending || query.isFetching) return 'checking'
  return query.isError || !Array.isArray(query.data) ? 'unavailable' : 'ready'
}
