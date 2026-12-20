import { useQuery } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'
import { numericCoreEngine } from '../model/editor-revision'
import type { XrayCompatibility } from '../model/engine-compatibility'
import type { ConfigEngine } from '../model/core-configuration-routes'

type Numeric = { id: number; name: string; type: string | null }
type Saved = XrayCompatibility & {
  id: string
  name: string
  revision: number
  native_summary: { listener_count?: number }
  editor_format: 'json-v1' | 'unsupported'
}
export type ConfigurationOption = { id: string; name: string; engine: ConfigEngine; saved?: Saved; portable?: boolean }

async function readXray(signal: AbortSignal): Promise<ConfigurationOption[]> {
  const { cores, total } = await $fetch<{ cores: Numeric[]; total: number }>('/api/cores/simple', {
    query: { all: true }, signal, retry: 0,
  })
  if (total > cores.length) throw new Error('Incomplete configuration list')
  return cores.filter(item => numericCoreEngine(item.type)).map(item => ({
    id: String(item.id), name: item.name, engine: 'xray',
  }))
}

async function readBlaze(signal: AbortSignal): Promise<ConfigurationOption[]> {
  const results: ConfigurationOption[] = []
  let offset = 0
  while (true) {
    const page = await $fetch<{ items: Saved[]; next_offset: number | null }>('/api/core-configurations/blazecore/catalog-page', {
      query: { limit: 100, offset, compatibility: true }, signal, retry: 0,
    })
    if (!Array.isArray(page.items) || page.items.length > 100) throw new Error('Invalid configuration page')
    for (const saved of page.items) results.push({ id: saved.id, name: saved.name, engine: 'blazecore', saved })
    if (page.next_offset === null) return results
    if (page.next_offset !== offset + 100 || page.items.length !== 100) throw new Error('Invalid configuration cursor')
    offset = page.next_offset
  }
}

export async function readConfigurationOptions(signal: AbortSignal) {
  const [numeric, documents] = await Promise.all([readXray(signal), readBlaze(signal)])
  const items = documents.map(item => ({ ...item, portable: item.saved?.xray_compatible === true }))
  return [...numeric, ...items].sort((a, b) => a.name.localeCompare(b.name))
}

export function useConfigurationOptions() {
  return useQuery({
    queryKey: ['configuration-options', 'all'],
    queryFn: ({ signal }) => readConfigurationOptions(signal),
    refetchOnWindowFocus: false,
    retry: false,
  })
}
