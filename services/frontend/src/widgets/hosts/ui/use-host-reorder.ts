import { useState, type Dispatch, type SetStateAction } from 'react'
import type { DragEndEvent, UniqueIdentifier } from '@dnd-kit/core'
import { arrayMove } from '@dnd-kit/sortable'
import type { BaseHost } from '@/shared/api/generated'
import { hostOrderRequest, saveHostOrder } from '@/features/manage-host'
import type { HostListFilters } from '@/features/filter-hosts'
import type { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { refreshHostsData } from './use-host-list-editor'
import { hasAdvanceHostFilters, sortHostsForDisplay } from './host-list-display'

type Translate = ReturnType<typeof useTranslation>['t']
type SetHosts = Dispatch<SetStateAction<BaseHost[] | undefined>>
type HostReorderProps = { hosts?: BaseHost[]; setHosts: SetHosts; filters: HostListFilters; canUpdate: boolean; t: Translate }

export function hostDropPriorities(hosts: BaseHost[] | undefined, source: UniqueIdentifier, target?: UniqueIdentifier): BaseHost[] | undefined {
  if (target === undefined || source === target || !hosts) return undefined

  const oldIndex = hosts.findIndex(host => host.id === source)
  const newIndex = hosts.findIndex(host => host.id === target)
  if (oldIndex === -1 || newIndex === -1) return undefined

  return arrayMove(hosts, oldIndex, newIndex).map((host, index) => ({ ...host, priority: index }))
}

function describeReorderError(error: unknown): string | undefined {
  const detail = (error as {data?: {detail?: unknown}})?.data?.detail
  if (typeof detail === 'string') return detail
  if (detail && typeof detail === 'object') {
    return Object.entries(detail).map(([field, message]) => `${field}: ${message}`).join('\n')
  }
}

async function persistHostOrder(updatedHosts: BaseHost[], originalHosts: BaseHost[], actions: {
  setHosts: SetHosts; setIsUpdatingPriorities: (updating: boolean) => void; t: Translate
}) {
  const { setHosts, setIsUpdatingPriorities, t } = actions
  const request = hostOrderRequest(originalHosts, updatedHosts)
  if (!request) return
  setHosts(updatedHosts)
  setIsUpdatingPriorities(true)
  try {
    await saveHostOrder(request)
    toast.success(t('host.priorityUpdated', { defaultValue: 'Host priorities updated' }))
  } catch (error) {
    setHosts(current => current === updatedHosts ? originalHosts : current)
    toast.error(t('host.priorityUpdateError', { defaultValue: 'Failed to update priorities' }), { description: describeReorderError(error) })
  } finally {
    await refreshHostsData()
    setIsUpdatingPriorities(false)
  }
}

export function useHostReorder({ hosts, setHosts, filters, canUpdate, t }: HostReorderProps) {
  const [isUpdatingPriorities, setIsUpdatingPriorities] = useState(false)
  const handleDragEnd = async (event: DragEndEvent) => {
    if (!hosts || !canUpdate || isUpdatingPriorities || filters.search?.trim() || hasAdvanceHostFilters(filters)) return
    const updatedHosts = hostDropPriorities(sortHostsForDisplay(hosts), event.active.id, event.over?.id)
    if (!updatedHosts) return
    await persistHostOrder(updatedHosts, hosts, { setHosts, setIsUpdatingPriorities, t })
  }
  return { handleDragEnd, isUpdatingPriorities }
}
