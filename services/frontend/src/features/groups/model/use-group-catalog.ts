import { useBulkDeleteGroups, useGetAllGroups } from '@/shared/api/generated'
import { GroupResponse } from '@/shared/api/generated'
import { useState } from 'react'
import { groupFormDefaultValues, groupFormSchema, type GroupFormValues } from './group-form'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { queryClient } from '@/shared/lib/query-client'
import { useBulkEnabledSelection } from '@/shared/lib/use-bulk-enabled-selection'
import { catalogEmptyState } from '@/shared/lib/catalog-search'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { useBulkDisableGroups, useBulkEnableGroups } from '@/shared/api/generated'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'

type Text = ReturnType<typeof useTranslation>['t']

const bulkCopy = {
  delete: {
    success: ['group.bulkDeleteSuccess', '{{count}} groups deleted successfully.'],
    failure: ['group.bulkDeleteFailed', 'Failed to delete selected groups.'],
    title: ['group.bulkDeleteTitle', 'Delete Selected Groups'],
    prompt: ['group.bulkDeletePrompt', 'Are you sure you want to delete {{count}} selected groups? This action cannot be undone.'],
  },
  enable: {
    success: ['group.bulkEnableSuccess', '{{count}} groups enabled successfully.'],
    failure: ['group.bulkEnableFailed', 'Failed to enable selected groups.'],
    title: ['group.bulkEnableTitle', 'Enable Selected Groups'],
    prompt: ['group.bulkEnablePrompt', 'Are you sure you want to enable {{count}} selected groups?'],
  },
  disable: {
    success: ['group.bulkDisableSuccess', '{{count}} groups disabled successfully.'],
    failure: ['group.bulkDisableFailed', 'Failed to disable selected groups.'],
    title: ['group.bulkDisableTitle', 'Disable Selected Groups'],
    prompt: ['group.bulkDisablePrompt', 'Are you sure you want to disable {{count}} selected groups?'],
  },
} as const

function refreshGroups() {
  void queryClient.invalidateQueries({ queryKey: ['/api/groups'] })
}

function useGroupPermissions() {
  const { admin } = useAdmin()
  const canCreateGroups = hasPermission(admin, 'groups', 'create')
  const canUpdateGroups = hasPermission(admin, 'groups', 'update')
  const canDeleteGroups = hasPermission(admin, 'groups', 'delete')
  const canUseBulkSelection = canUpdateGroups || canDeleteGroups
  return { canCreateGroups, canUpdateGroups, canDeleteGroups, canUseBulkSelection }
}

function useGroupForm(onOpenChange: (open: boolean) => void, canUpdateGroups: boolean) {
  const [editingGroup, setEditingGroup] = useState<GroupResponse | null>(null)
  const form = useForm<GroupFormValues>({
    resolver: zodResolver(groupFormSchema),
    defaultValues: groupFormDefaultValues,
  })

  const handleEdit = (group: GroupResponse) => {
    if (!canUpdateGroups) return

    setEditingGroup(group)
    form.reset({
      name: group.name,
      inbound_tags: group.inbound_tags || [],
      is_disabled: group.is_disabled,
    })
    onOpenChange(true)
  }
  return { editingGroup, form, handleEdit, changeFormOpen: (open: boolean) => closeGroupForm(open, form, setEditingGroup, onOpenChange) }
}

function closeGroupForm(
  open: boolean, form: ReturnType<typeof useForm<GroupFormValues>>,
  edit: (group: GroupResponse | null) => void, onOpenChange: (open: boolean) => void,
) {
  if (!open) {
    edit(null)
    form.reset(groupFormDefaultValues)
  }
  onOpenChange(open)
}

function toggleMessage(group: GroupResponse, t: Text, success: boolean) {
  const name = group.name
  if (success) return t(group.is_disabled ? 'group.enableSuccess' : 'group.disableSuccess', {
    name, defaultValue: `Group "{name}" has been ${group.is_disabled ? 'enabled' : 'disabled'} successfully`,
  })
  return t(group.is_disabled ? 'group.enableFailed' : 'group.disableFailed', {
    name, defaultValue: `Failed to ${group.is_disabled ? 'enable' : 'disable'} group "{name}"`,
  })
}

function useToggleGroup(t: Text, canUpdateGroups: boolean) {
  const { mutateAsync: enable } = useBulkEnableGroups()
  const { mutateAsync: disable } = useBulkDisableGroups()
  return async (group: GroupResponse) => {
    if (!canUpdateGroups) return
    try {
      const write = group.is_disabled ? enable : disable
      await write({ data: { ids: [group.id] } })
      void queryClient.invalidateQueries({ queryKey: ['/api/group/' + group.id] })
      toast.success(t('success', { defaultValue: 'Success' }), { description: toggleMessage(group, t, true) })
      refreshGroups()
    } catch {
      toast.error(t('error', { defaultValue: 'Error' }), { description: toggleMessage(group, t, false) })
    }
  }
}

function useGroupQuery(enabled: boolean) {
  const { search: searchQuery, debouncedSearch, setSearch } = useDebouncedSearch()
  const [offset, setOffset] = useState(0)
  const [viewMode, setViewMode] = usePersistedViewMode('view-mode:groups')
  const limit = 20
  const params = { offset, limit, search: debouncedSearch || undefined }
  const query = useGetAllGroups(params, { query: { enabled } })
  const groupsData = query.isSuccess ? query.data : undefined
  const filteredGroups = groupsData?.groups
  const isCurrentlyLoading = query.isPending
  const empty = catalogEmptyState(filteredGroups, searchQuery, isCurrentlyLoading || query.isError)
  const setSearchQuery = (text: string) => { setOffset(0); setSearch(text) }
  return { groupsData, filteredGroups, handleRefresh: query.refetch, isCurrentlyLoading, isFetching: query.isFetching, isError: query.isError,
    ...empty, searchQuery, setSearchQuery, setViewMode, viewMode, offset, limit, setOffset, total: groupsData?.total ?? 0 }

}

function useBulkGroupMutations() {
  return { delete: useBulkDeleteGroups(), enable: useBulkEnableGroups(), disable: useBulkDisableGroups() }
}

function useGroupBulk(t: Text, groups: GroupResponse[], rights: ReturnType<typeof useGroupPermissions>) {
  const { selectedIds, setSelectedIds, state, eligibleCounts } = useBulkEnabledSelection({
    rows: groups, isDisabled: row => !!row.is_disabled,
    copy: bulkCopy, t, mutations: useBulkGroupMutations(), refresh: refreshGroups,
    allowed: { delete: rights.canDeleteGroups, enable: rights.canUpdateGroups, disable: rights.canUpdateGroups },
  })
  return { ...state, selectedGroupIds: selectedIds, setSelectedGroupIds: setSelectedIds,
    enableEligibleCount: eligibleCounts.enable, disableEligibleCount: eligibleCounts.disable }
}

export function useGroupCatalog(onOpenChange: (open: boolean) => void, catalogOpen: boolean) {
  const { t } = useTranslation()
  const rights = useGroupPermissions()
  const { groupsData, ...list } = useGroupQuery(catalogOpen)
  return {
    ...rights, ...list, ...useGroupForm(onOpenChange, rights.canUpdateGroups),
    ...useGroupBulk(t, groupsData?.groups ?? [], rights), handleToggleStatus: useToggleGroup(t, rights.canUpdateGroups),
  }
}
