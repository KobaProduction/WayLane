import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'

import { decodeSavedCatalogPage } from './saved-catalog-page'

export type { SavedCoreDocument } from './saved-catalog-page'
import { invalidateConfigurations, savedCatalogPage as pageUrl } from '@/entities/core-config'
const pageSize = 50

function useCatalogQuery(term: string, offset: number, enabled: boolean) {
  return useQuery({
    queryKey: [pageUrl, term, offset],
    enabled,
    queryFn: ({ signal }) =>
      $fetch<unknown>(pageUrl, { signal, query: { search: term, limit: pageSize, offset } })
        .then(payload => decodeSavedCatalogPage(payload, offset, pageSize)),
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
  const load = () => invalidateConfigurations(cache)
  const available = !waitingForSearch && !isError
  return {
    items: available ? data?.items ?? [] : [],
    loading: waitingForSearch || isPending || isFetching,
    error: !waitingForSearch && isError,
    search, setSearch: (value: string) => { setOffset(0); setSearch(value) }, load, offset,
    previous: () => setOffset(Math.max(0, offset - pageSize)),
    nextOffset: available ? data?.next_offset ?? null : null, setOffset,
  }
}
