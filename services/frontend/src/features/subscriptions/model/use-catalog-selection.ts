import { listSubscriptions } from '@/entities/subscription'
import { useAdmin } from '@/entities/administrator'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import { catalogApiQuery, catalogPageSize, readCatalogLocation, selectCatalogOwner, updateCatalogLocation, type CatalogFilters } from './catalog-filters'
import { catalogTrafficKey, useCatalogTraffic } from './use-catalog-traffic'
import { selectionHasManagedSubscription } from './product-subscriptions'

function useCatalogNavigation() {
  const [params, setParams] = useSearchParams()
  const filters = readCatalogLocation(params)
  const setOffset = (offset: number) => setParams(updateCatalogLocation(params, { ...filters, offset }))
  const changeFilters = (change: Partial<CatalogFilters>) =>
    setParams(updateCatalogLocation(params, { ...filters, ...change, offset: 0 }))
  const selectOwner = (ownerId: number | null) => setParams(selectCatalogOwner(params, ownerId))
  return { filters, changeFilters, setOffset, selectOwner }
}

function useCatalogPage(scope: string, ownerId: number | null) {
  const { admin } = useAdmin()
  useCatalogTraffic(admin?.id, ownerId)
  return useQuery({
    queryKey: [...catalogTrafficKey, 'page', admin?.id, scope],
    queryFn: async ({ signal }) => {
      const result = await listSubscriptions(scope, signal)
      if (ownerId !== null && result.owner_scope_id !== ownerId) throw new Error('Unconfirmed subscription owner')
      return result
    },
  })
}

export function useCatalogSelection(ownerId: number | null) {
  const { filters, changeFilters, setOffset, selectOwner } = useCatalogNavigation()
  const scope = catalogApiQuery(filters, ownerId)
  const [selection, select] = useState<{ scope: string; ids: string[] } | null>(null)
  const list = useCatalogPage(scope, ownerId)
  const selectedUuids = list.data?.items.filter(item => selection?.scope === scope && selection.ids.includes(item.uuid)).map(item => item.uuid) ?? []
  const setSelectedUuids = (ids: string[]) => select({ scope, ids })
  const toggleSelection = (uuid: string, checked: boolean) =>
    setSelectedUuids(checked ? [...new Set([...selectedUuids, uuid])] : selectedUuids.filter(id => id !== uuid))
  const changePage = (offset: number) => { select(null); setOffset(offset) }
  const filter = (change: Partial<CatalogFilters>) => { select(null); changeFilters(change) }
  return {
    list, filters, filter, ownerId, selectOwner, offset: filters.offset, setOffset, pageSize: catalogPageSize, selectedUuids, setSelectedUuids, toggleSelection, changePage,
    selectedHasCoreManaged: selectionHasManagedSubscription(list.data?.items, selectedUuids),
  }
}
