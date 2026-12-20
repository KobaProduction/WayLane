import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useGetAdmins, type AdminDetails, type AdministratorCounts } from '@/entities/administrator'
import { DeleteAlertDialog, ResetUsersUsageConfirmationDialog, ToggleAdminStatusModal, useAdminBulkActions } from '@/features/admins'
import { DataTable } from './data-table'
import { setupColumns } from './columns'
import { Filters, PaginationControls } from './filters'
import { useCallback, useEffect, useReducer, useState, useRef } from 'react'
import { adminFiltersReducer, linkedAdminFilters } from '../model/admin-filters'
import { getAdminsPerPageLimitSize, setAdminsPerPageLimitSize } from '@/shared/lib/dashboardPreferenceStorage'
import { useAdmin } from '@/entities/administrator'
import { BulkActionItem, BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { Power, PowerOff, RefreshCw, Trash2 } from 'lucide-react'
import { canPreviewAdminSubscriptions, hasPermission } from '@/entities/administrator'
import type { AdminsResponse } from '@/shared/api/generated'
import { adminSelectedIds, type AdminBulkAction, type AdminBulkIntent } from '../model/admin-selection'

interface AdminsTableProps {
  onEdit: (admin: AdminDetails) => void
  onDelete: (admin: AdminDetails) => void
  onToggleStatus: (admin: AdminDetails) => void
  onResetUsage: (admin: AdminDetails) => void
  onTotalAdminsChange?: (counts: AdministratorCounts | null) => void
}

type AdminTableTranslation = ReturnType<typeof useTranslation>['t']

const bulkActionCopy = {
  delete: {
    title: 'admins.bulkDeleteTitle', titleDefault: 'Delete Selected Admins',
    prompt: 'admins.bulkDeletePrompt', promptDefault: 'Are you sure you want to delete {{count}} selected admins? This action cannot be undone.',
    label: 'adminSubscriptionPreview.accountsDelete', icon: Trash2,
  },
  reset: {
    title: 'admins.bulkResetTitle', titleDefault: 'Reset Usage for Selected Admins',
    prompt: 'admins.bulkResetPrompt', promptDefault: 'Are you sure you want to reset usage for {{count}} selected admins?',
    label: 'adminSubscriptionPreview.accountsReset', icon: RefreshCw,
  },
  enable: {
    title: 'admins.bulkEnableTitle', titleDefault: 'Enable Selected Admins',
    prompt: 'admins.bulkEnablePrompt', promptDefault: 'Are you sure you want to enable {{count}} selected admins?',
    label: 'adminSubscriptionPreview.accountsEnable', icon: Power,
  },
  disable: {
    title: 'admins.bulkDisableTitle', titleDefault: 'Disable Selected Admins',
    prompt: 'admins.bulkDisablePrompt', promptDefault: 'Are you sure you want to disable {{count}} selected admins?',
    label: 'adminSubscriptionPreview.accountsDisable', icon: PowerOff,
  },
} as const

function useAdminTablePermissions() {
  const { admin } = useAdmin()
  const canUpdate = hasPermission(admin, 'admins', 'update')
  const canDelete = hasPermission(admin, 'admins', 'delete')
  const canReset = hasPermission(admin, 'admins', 'reset_usage')
  return {
    canUpdate, canDelete, canReset, canSelect: canUpdate || canDelete || canReset, username: admin?.username,
    canPreviewSubscriptions: (id: number | null | undefined) => canPreviewAdminSubscriptions(admin, id),
  }
}

function useAdminSearch() {
  const [params, setParams] = useSearchParams()
  const [filters, dispatch] = useReducer(adminFiltersReducer, params, query => linkedAdminFilters(query, getAdminsPerPageLimitSize()))
  const handleSearch = (username: string) => {
    dispatch({ type: 'search', username })
    if (!params.has('username')) return
    const next = new URLSearchParams(params)
    next.delete('username')
    next.delete('admin')
    setParams(next, { replace: true })
  }
  return { filters, dispatch, handleSearch }
}

function useAdminTablePaging() {
  const { filters, dispatch, handleSearch } = useAdminSearch()
  const [isChangingPage, setIsChangingPage] = useState(false)
  const currentPage = Math.floor(filters.offset / filters.limit)
  return {
    filters, currentPage, isChangingPage, setIsChangingPage,
    handleSearch,
    handleSort: (column: string, fromDropdown = false) => dispatch({ type: 'sort', column, fromDropdown }),
    handlePageChange: (page: number) => {
      if (page === currentPage || isChangingPage) return
      setIsChangingPage(true)
      dispatch({ type: 'page', page })
    },
    handleItemsPerPageChange: (limit: number) => {
      dispatch({ type: 'resize', limit })
      setAdminsPerPageLimitSize(limit.toString())
    },
  }
}

function useExposeAdminCounts(data: AdminsResponse | undefined, onChange: AdminsTableProps['onTotalAdminsChange']) {
  useEffect(() => {
    onChange?.(data ? { total: data.total, active: data.active, disabled: data.disabled, limited: data.limited } : null)
  }, [data, onChange])
}

function useAdminTableData(paging: ReturnType<typeof useAdminTablePaging>, onCounts: AdminsTableProps['onTotalAdminsChange']) {
  const { filters, isChangingPage, setIsChangingPage } = paging
  const { data: response, isLoading, isFetching, refetch } = useGetAdmins(filters, {
    query: { staleTime: 0, gcTime: 0, retry: 1 },
  })
  const admins = response?.admins || []
  const first = useRef(true)
  useExposeAdminCounts(response, onCounts)
  useEffect(() => { if (admins && first.current) first.current = false }, [admins])
  useEffect(() => {
    if (!isFetching && isChangingPage) setIsChangingPage(false)
  }, [isFetching, isChangingPage, setIsChangingPage])
  const isCurrentlyLoading = isLoading || (isFetching && !response)
  return {
    admins, refetch, total: response?.total || 0,
    isLoading: isCurrentlyLoading && first.current, isPageLoading: isChangingPage || (isFetching && !first.current),
  }
}

function useAdminActionDialog(action: (admin: AdminDetails) => void) {
  const [target, setTarget] = useState<AdminDetails | null>(null)
  const [open, setOpen] = useState(false)
  const choose = (admin: AdminDetails) => {
    setTarget(admin)
    setOpen(true)
  }
  const confirm = async () => {
    if (!target) return
    action(target)
    setOpen(false)
    setTarget(null)
  }
  return { target, open, setOpen, choose, confirm, close: () => setOpen(false) }
}

function useAdminRowActions(props: AdminsTableProps, permissions: ReturnType<typeof useAdminTablePermissions>) {
  const remove = useAdminActionDialog(props.onDelete)
  const status = useAdminActionDialog(props.onToggleStatus)
  const reset = useAdminActionDialog(props.onResetUsage)
  return {
    remove, status, reset,
    edit: permissions.canUpdate ? props.onEdit : undefined,
    deleteAdmin: permissions.canDelete ? remove.choose : undefined,
    toggleStatus: permissions.canUpdate ? status.choose : undefined,
    resetUsage: permissions.canReset ? reset.choose : undefined,
  }
}

function useAdminSelection(admins: AdminDetails[], scope: string, username: string | undefined) {
  const [picked, setPicked] = useState<{ scope: string; ids: number[] } | null>(null)
  const accept = useCallback((ids: number[]) => setPicked({ scope, ids }), [scope])
  const ids = adminSelectedIds(admins, picked?.scope === scope ? picked.ids : [], username)
  const clearSelection = () => setPicked(null)
  return {
    clearSelection, ids, count: ids.delete.length,
    enableCount: ids.enable.length, disableCount: ids.disable.length,
    accept,
  }
}

function toolbarBulkActions(
  t: AdminTableTranslation, permissions: ReturnType<typeof useAdminTablePermissions>,
  selection: ReturnType<typeof useAdminSelection>, choose: (action: AdminBulkAction) => void,
): BulkActionItem[] {
  if (!selection.count) return []
  const choices: AdminBulkAction[] = []
  if (permissions.canDelete) choices.push('delete')
  if (permissions.canReset) choices.push('reset')
  if (permissions.canUpdate && selection.disableCount > 0) choices.push('disable')
  if (permissions.canUpdate && selection.enableCount > 0) choices.push('enable')
  return choices.map(key => ({
    key, label: t(bulkActionCopy[key].label), icon: bulkActionCopy[key].icon, onClick: () => choose(key),
    ...(key === 'delete' ? { direct: true, destructive: true } : {}),
  }))
}

function describeBulkAction(
  intent: AdminBulkIntent | null, t: AdminTableTranslation, requests: ReturnType<typeof useAdminBulkActions>,
) {
  if (!intent) return null
  const { action, ids } = intent
  const copy = bulkActionCopy[action]
  const request = requests[action]
  return {
    title: t(copy.title, { defaultValue: copy.titleDefault }),
    description: t(copy.prompt, { count: ids.length, defaultValue: copy.promptDefault }),
    actionLabel: t(copy.label), onConfirm: () => void request.run(ids), isPending: request.pending, destructive: action === 'delete',
  }
}

function useAdminBulkToolbar(permissions: ReturnType<typeof useAdminTablePermissions>, selection: ReturnType<typeof useAdminSelection>) {
  const { t } = useTranslation()
  const [intent, setIntent] = useState<AdminBulkIntent | null>(null)
  const requests = useAdminBulkActions(() => { selection.clearSelection(); setIntent(null) })
  const choose = (action: AdminBulkAction) => setIntent({ action, ids: [...selection.ids[action]] })
  return {
    actions: toolbarBulkActions(t, permissions, selection, choose),
    dialog: describeBulkAction(intent, t, requests),
    close: (open: boolean) => { if (!open) setIntent(null) },
  }
}

function AdminTableDialogs({ actions, bulk }: {
  actions: ReturnType<typeof useAdminRowActions>; bulk: ReturnType<typeof useAdminBulkToolbar>
}) {
  const { remove, status, reset } = actions
  return <>
    {remove.target && <DeleteAlertDialog admin={remove.target} isOpen={remove.open} onClose={remove.close} onConfirm={remove.confirm} />}
    {status.target && <ToggleAdminStatusModal admin={status.target} isOpen={status.open} onClose={status.close} onConfirm={status.confirm} />}
    {reset.target && <ResetUsersUsageConfirmationDialog adminUsername={reset.target.username}
      onConfirm={reset.confirm} isOpen={reset.open} onClose={reset.close} />}
    {bulk.dialog && <BulkActionAlertDialog open onOpenChange={bulk.close} {...bulk.dialog} />}
  </>
}

function scopedAdminPaging(paging: ReturnType<typeof useAdminTablePaging>, clear: () => void) {
  return {
    search: (username: string) => { clear(); paging.handleSearch(username) },
    sort: (column: string, fromDropdown?: boolean) => { clear(); paging.handleSort(column, fromDropdown) },
    page: (page: number) => { clear(); paging.handlePageChange(page) },
    resize: (limit: number) => { clear(); paging.handleItemsPerPageChange(limit) },
  }
}

function useLinkedAdmin(rows: AdminDetails[], edit: AdminsTableProps['onEdit'] | undefined) {
  const [params, setParams] = useSearchParams()
  const target = params.get('admin')
  const username = params.get('username')
  const opened = useRef<string | null>(null)
  useEffect(() => {
    if (!target || !edit || opened.current === target) return
    const account = rows.find(row => String(row.id) === target && row.username === username)
    if (!account) return
    opened.current = target
    edit(account)
    const next = new URLSearchParams(params)
    next.delete('admin')
    setParams(next, { replace: true })
  }, [target, username, rows, edit, params, setParams])
}

export default function AdminsTable(props: AdminsTableProps) {
  const { t } = useTranslation()
  const permissions = useAdminTablePermissions()
  const paging = useAdminTablePaging()
  const data = useAdminTableData(paging, props.onTotalAdminsChange)
  const selection = useAdminSelection(data.admins, JSON.stringify(paging.filters), permissions.username)
  const row = useAdminRowActions(props, permissions)
  useLinkedAdmin(data.admins, row.edit)
  const bulk = useAdminBulkToolbar(permissions, selection)
  const pageActions = scopedAdminPaging(paging, selection.clearSelection)
  const columns = setupColumns({
    t, handleSort: pageActions.sort, filters: paging.filters, currentAdminUsername: permissions.username,
    onEdit: row.edit, onDelete: row.deleteAdmin, toggleStatus: row.toggleStatus, onResetUsage: row.resetUsage,
    canPreviewSubscriptions: permissions.canPreviewSubscriptions,
  })
  const itemsPerPage = paging.filters.limit
  return (
    <div>
      <Filters filters={paging.filters} onSearch={pageActions.search} handleSort={pageActions.sort} refetch={data.refetch} />
      {permissions.canSelect && <BulkActionsBar selectedCount={selection.count} onClear={selection.clearSelection} actions={bulk.actions} />}
      <DataTable columns={columns} data={data.admins} onEdit={row.edit} onDelete={row.deleteAdmin}
        onToggleStatus={row.toggleStatus} onResetUsage={row.resetUsage} canPreviewSubscriptions={permissions.canPreviewSubscriptions}
        onSelectionChange={permissions.canSelect ? selection.accept : undefined}
        selectedIds={selection.ids.delete} currentAdminUsername={permissions.username} enableSelection={permissions.canSelect}
        setStatusToggleDialogOpen={row.status.setOpen} isLoading={data.isLoading} isFetching={data.isPageLoading} />
      <PaginationControls currentPage={paging.currentPage} totalPages={Math.ceil(data.total / itemsPerPage)}
        itemsPerPage={itemsPerPage} totalItems={data.total} isLoading={data.isPageLoading}
        onPageChange={pageActions.page} onItemsPerPageChange={pageActions.resize} />
      <AdminTableDialogs actions={row} bulk={bulk} />
    </div>
  )
}
