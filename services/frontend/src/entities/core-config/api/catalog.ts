import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'
import type { ConfigEngine } from '../model/core-configuration-routes'
import type { ConfigurationOption } from './use-configuration-options'

const hostCounts = '/api/cores/host-counts'
export const savedCatalogPage = '/api/core-configurations/blazecore/catalog-page'
const endpoint = '/api/cores/archive'
export const archivePageSize = 50
export type ArchiveTarget = Pick<ConfigurationOption, 'engine' | 'id' | 'name'>
export type ArchivedConfig = ArchiveTarget & { archived_at: string; revision: number }
type Page = { items: ArchivedConfig[]; next_offset: number | null }

export function archiveUrl(item: ArchiveTarget) {
  return endpoint + '/' + item.engine + '/' + encodeURIComponent(item.id)
}

export function useArchivePage(offset: number) {
  return useQuery({
    queryKey: [endpoint, offset],
    queryFn: ({ signal }) => $fetch<Page>(endpoint, { query: { limit: archivePageSize, offset }, signal, retry: 0 }),
    retry: false,
  })
}

export function useArchiveEligibility(item: ArchiveTarget) {
  const url = archiveUrl(item)
  return useQuery({
    queryKey: [endpoint, item.engine, item.id],
    queryFn: ({ signal }) => $fetch<{ allowed: boolean }>(url, { signal, retry: 0 }),
    gcTime: 0, retry: false,
  })
}

export function useConfigurationHostCounts(assigned: string[] | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [hostCounts, assigned],
    queryFn: ({ signal }) => $fetch<Record<string, number>>(hostCounts, { signal, retry: 0 }),
    enabled, retry: false, gcTime: 0,
  })
}

const optionsEndpoint = '/api/cores/options'
export type ConfigurationVisibility = { name: string } & ({ archived: true } | { archived: false; show_in_hosts: boolean })

function configurationPath(engine: ConfigEngine, id: string) {
  return engine + '/' + encodeURIComponent(id)
}

export function configurationVisibilityQuery(engine: ConfigEngine, id: string) {
  const queryKey = [optionsEndpoint, configurationPath(engine, id)] as const
  return queryOptions({
    queryKey, retry: false, gcTime: 0,
    queryFn: ({ signal }) => $fetch<ConfigurationVisibility>(queryKey.join('/'), { signal, retry: 0 }),
  })
}

export function setHostVisibility(engine: ConfigEngine, id: string, enabled: boolean) {
  return $fetch('/api/cores/host-visibility/' + configurationPath(engine, id), {
    method: 'PUT', body: { show_in_hosts: enabled }, retry: 0,
  })
}

const visibilityKeys = [
  hostCounts, '/api/hosts', '/api/inbounds', '/api/inbounds/details', '/api/groups/inbound-options',
]

export async function invalidateConfigurations(cache: QueryClient, scope: 'catalog' | 'visibility' = 'catalog') {
  const keys = scope === 'visibility' ? visibilityKeys : [
    ...visibilityKeys, endpoint, 'configuration-options', '/api/cores', '/api/cores/simple',
    savedCatalogPage, optionsEndpoint, 'archived-document', 'saved-core-deletion',
  ]
  await Promise.all(keys.map(key => cache.invalidateQueries({ queryKey: [key] })))
}

export type SavedAssignments = {
  items: { node_uuid: string; display_name: string }[]
  count: number
}

export function assignmentCheck(item: { id: string; revision: number }, enabled: boolean) {
  return {
    queryKey: ['saved-core-deletion', item.id, item.revision], enabled,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      $fetch<SavedAssignments>(`/api/core-configurations/blazecore/${encodeURIComponent(item.id)}/assignments`, { signal }),
    gcTime: 0, retry: false, refetchOnWindowFocus: true,
  }
}
