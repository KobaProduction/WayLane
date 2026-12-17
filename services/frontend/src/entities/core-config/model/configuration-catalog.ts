import type { CoreResponse } from '@/shared/api/generated'

export function configurationTypeLabel(type: CoreResponse['type'], config?: CoreResponse['config']): string | null {
  switch (type) {
    case 'xray': return 'Xray'
    case 'wg': return config?.engine === 'amneziawg' ? 'AmneziaWG' : 'WireGuard'
    case 'mtproto': return 'MTProto'
    case 'singbox': return 'sing-box'
    default: return null
  }
}

export function configurationCatalogState({ isPending, isError, hasData }: { isPending: boolean; isError: boolean; hasData: boolean }) {
  if (isError) return 'error'
  if (isPending || !hasData) return 'loading'
  return 'ready'
}

export function filterConfigurations(cores: readonly CoreResponse[], query: string) {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...cores]
  return cores.filter(core => core.name.toLowerCase().includes(needle) ||
    configurationTypeLabel(core.type, core.config)?.toLowerCase().includes(needle))
}

export function availableConfigurationSelection(cores: readonly CoreResponse[], ids: readonly number[]) {
  const available = new Set(cores.map(core => core.id))
  return ids.filter(id => available.has(id))
}
