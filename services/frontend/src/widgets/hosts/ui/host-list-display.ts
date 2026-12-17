import type { UniqueIdentifier } from '@dnd-kit/core'
import type { HostListFilters } from '@/features/filter-hosts'
import type { BaseHost } from '@/shared/api/generated'
import { useEffect, useMemo, useState } from 'react'

export function hasAdvanceHostFilters(filters: HostListFilters): boolean {
  return Boolean(
    filters.status?.length || filters.inbound_tags?.length || filters.security || typeof filters.is_disabled === 'boolean',
  )
}

export function sortHostsForDisplay(hosts: BaseHost[]): BaseHost[] {
  return [...hosts].sort((a, b) => {
    const priorityA = a.priority ?? 0
    const priorityB = b.priority ?? 0
    return priorityA !== priorityB ? priorityA - priorityB : (a.id ?? 0) - (b.id ?? 0)
  })
}

function listIncludesQuery(value: unknown, query: string): boolean {
  return Array.isArray(value) && value.some(item => item.toLowerCase().includes(query))
}

function matchesHostSearch(host: BaseHost, query: string): boolean {
  const values = [
    host.remark?.toLowerCase().includes(query),
    listIncludesQuery(host.address, query),
    host.inbound_tag?.toLowerCase().includes(query),
    listIncludesQuery(host.host, query),
    listIncludesQuery(host.sni, query),
    host.port?.toString().includes(query),
  ]
  return values.some(Boolean)
}

function matchesHostStatus(host: BaseHost, filter: HostListFilters['status']): boolean {
  if (!filter?.length) return true
  return Boolean(host.status?.length && filter.some(status => host.status?.includes(status)))
}

function matchesHostInbound(host: BaseHost, filter: HostListFilters['inbound_tags']): boolean {
  if (!filter?.length) return true
  return Boolean(host.inbound_tag && filter.includes(host.inbound_tag))
}

export function filterHostsForDisplay(sortedHosts: BaseHost[], filters: HostListFilters): BaseHost[] {
  const query = filters.search?.toLowerCase().trim()
  return sortedHosts.filter(host => {
    if (query && !matchesHostSearch(host, query)) return false
    if (!matchesHostStatus(host, filters.status) || !matchesHostInbound(host, filters.inbound_tags)) return false
    if (filters.security && (host.security || 'inbound_default') !== filters.security) return false
    if (typeof filters.is_disabled === 'boolean' && Boolean(host.is_disabled) !== filters.is_disabled) return false
    return true
  })
}

type HostDisplayStatus = {
  hosts?: BaseHost[]
  sortedHosts: BaseHost[]
  filteredHosts: BaseHost[]
  filters: HostListFilters
  canUpdate: boolean
  isUpdatingPriorities: boolean
  isRefreshing: boolean
}

export function hostDisplayStatus({ hosts, sortedHosts, filteredHosts, filters, canUpdate, isUpdatingPriorities, isRefreshing }: HostDisplayStatus) {
  const filtering = Boolean(filters.search?.trim()) || hasAdvanceHostFilters(filters)
  const isSortingDisabled = !canUpdate || isUpdatingPriorities || filtering
  const isCurrentlyLoading = hosts === undefined || (isRefreshing && sortedHosts.length === 0)
  const noMatches = !isCurrentlyLoading && filteredHosts.length === 0
  const isEmpty = noMatches && !filtering && sortedHosts.length === 0
  const isSearchEmpty = noMatches && filtering
  return { isSortingDisabled, isCurrentlyLoading, isEmpty, isSearchEmpty }
}

export function useHostsCollection(data: BaseHost[] | undefined, filters: HostListFilters) {
  const [hosts, setHosts] = useState<BaseHost[] | undefined>(data)
  useEffect(() => {
    if (data !== undefined) setHosts(data)
  }, [data])

  const sortableHosts = hosts?.filter(host => host.id !== null).map(host => ({ id: host.id as UniqueIdentifier })) ?? []
  const sortedHosts = sortHostsForDisplay(hosts ?? [])
  const filteredHosts = useMemo(() => filterHostsForDisplay(sortedHosts, filters), [sortedHosts, filters])
  return { hosts, setHosts, sortableHosts, sortedHosts, filteredHosts }
}

export type HostsCollection = ReturnType<typeof useHostsCollection>
