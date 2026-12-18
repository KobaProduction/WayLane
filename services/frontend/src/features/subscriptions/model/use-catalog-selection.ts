import { SUBSCRIPTION_QUERY_KEY, listSubscriptions } from '@/entities/subscription'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import { catalogApiQuery, catalogPageSize, readCatalogLocation, updateCatalogLocation, type CatalogFilters } from './catalog-filters'
import { selectionHasManagedSubscription } from './product-subscriptions'

function useCatalogNavigation() {
  const [params, setParams] = useSearchParams()
  const filters = readCatalogLocation(params)
  const setOffset = (offset: number) => setParams(updateCatalogLocation(params, { ...filters, offset }))
  const changeFilters = (change: Partial<CatalogFilters>) =>
    setParams(updateCatalogLocation(params, { ...filters, ...change, offset: 0 }))
  return { filters, changeFilters, setOffset }
}

export function useCatalogSelection() {
  const { filters, changeFilters, setOffset } = useCatalogNavigation()
  const scope = catalogApiQuery(filters)
  const [selection, select] = useState<{ scope: string; ids: string[] } | null>(null)
  const list = useQuery({ queryKey: [...SUBSCRIPTION_QUERY_KEY, scope], queryFn: ({ signal }) => listSubscriptions(scope, signal) })
  const selectedUuids = list.data?.items.filter(item => selection?.scope === scope && selection.ids.includes(item.uuid)).map(item => item.uuid) ?? []
  const setSelectedUuids = (ids: string[]) => select({ scope, ids })
  const toggleSelection = (uuid: string, checked: boolean) =>
    setSelectedUuids(checked ? [...new Set([...selectedUuids, uuid])] : selectedUuids.filter(id => id !== uuid))
  const changePage = (offset: number) => { select(null); setOffset(offset) }
  const filter = (change: Partial<CatalogFilters>) => { select(null); changeFilters(change) }
  return {
    list, filters, filter, offset: filters.offset, setOffset, pageSize: catalogPageSize, selectedUuids, setSelectedUuids, toggleSelection, changePage,
    selectedHasCoreManaged: selectionHasManagedSubscription(list.data?.items, selectedUuids),
  }
}
