import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'

export type SavedCoreDocument = {
  id: string
  name: string
  revision: number
  native_summary: { listener_count?: number; names?: string[] }
  updated_at: string
  editor_format?: 'json-v1' | 'unsupported'
}

type SavedCatalogPage = { items: SavedCoreDocument[]; next_offset: number | null }
const pageUrl = '/api/core-configurations/blazecore/catalog-page'
const pageSize = 50

function useCatalogQuery(term: string, offset: number, enabled: boolean) {
  return useQuery({
    queryKey: [pageUrl, term, offset],
    enabled,
    queryFn: ({ signal }) =>
      $fetch<SavedCatalogPage>(pageUrl, { signal, query: { search: term, limit: pageSize, offset } }),
    retry: false,
  })
}

export function useSavedCatalogPage(canRead: boolean) {
  const { search, debouncedSearch, setSearch } = useDebouncedSearch()
  const [offset, setOffset] = useState(0)
  const term = debouncedSearch?.trim() ?? ''
  const waitingForSearch = term !== search.trim()
  const cache = useQueryClient()
  const { data, isFetching, isPending, isError } = useCatalogQuery(term, offset, canRead && !waitingForSearch)
  const load = () => cache.invalidateQueries({ queryKey: [pageUrl] })
  return {
    items: waitingForSearch ? [] : data?.items ?? [],
    loading: waitingForSearch || isPending || isFetching,
    error: !waitingForSearch && isError,
    search, setSearch: (value: string) => { setOffset(0); setSearch(value) }, load, offset,
    previous: () => setOffset(Math.max(0, offset - pageSize)),
    nextOffset: waitingForSearch ? null : data?.next_offset ?? null, setOffset,
  }
}
