import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw, Search, Trash2, X } from 'lucide-react'

import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { Skeleton } from '@/shared/ui/skeleton'
import { CatalogReadFailure } from '@/shared/ui/catalog-read-failure'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'

import ViewToggle from '@/shared/ui/view-toggle'
import { ListGenerator } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'

import useDirDetection from '@/shared/lib/use-dir-detection'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { cn } from '@/shared/lib/utils'
import { isProtectedRole, useGetRoles, type AdminRoleResponse } from '@/entities/admin-role'

import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { BulkActionItem, BulkActionsBar } from '@/shared/ui/bulk-actions-bar'

import { AdminRoleModal, useAdminRoleActions } from '@/features/admin-roles'
import AdminRoleCard from './admin-role-card'
import { useAdminRolesListColumns } from './use-admin-roles-list-columns'

interface AdminRolesListProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean, source?: HTMLElement | null) => void
  restoreFocus: () => void
}


type RoleViewMode = ReturnType<typeof usePersistedViewMode>[0]

function AdminRolesToolbar({ dir, searchQuery, setSearchQuery, handleRefresh, isFetching, viewMode, setViewMode }: {
  dir: string; searchQuery: string; setSearchQuery: (value: string) => void; handleRefresh: () => void
  isFetching: boolean; viewMode: RoleViewMode; setViewMode: ReturnType<typeof usePersistedViewMode>[1]
}) {
  const { t } = useTranslation()
  return (
    <div dir={dir} className="flex items-center gap-2 md:gap-4">
      <div className="relative min-w-0 flex-1 md:w-[calc(100%/3-10px)] md:flex-none">
        <Search className={cn('absolute', dir === 'rtl' ? 'right-2' : 'left-2', 'text-muted-foreground top-1/2 h-4 w-4 -translate-y-1/2')} />
        <Input aria-label={t('search')} placeholder={t('search', { defaultValue: 'Search' })} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className={cn('pr-10 pl-8', dir === 'rtl' && 'pr-8 pl-10')} />
        {searchQuery && (
          <button
            type="button"
            aria-label={t('listControls.clearSearch')}
            onClick={() => setSearchQuery('')}
            className={cn('absolute', dir === 'rtl' ? 'left-2' : 'right-2', 'text-muted-foreground hover:text-foreground top-1/2 -translate-y-1/2')}
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="flex flex-shrink-0 items-center gap-2">
        <Button
          type="button"
          size="icon-md"
          variant="ghost"
          onClick={handleRefresh}
          className={cn('h-9 w-9 rounded-lg border', isFetching && 'opacity-70')}
          aria-label={t('autoRefresh.refreshNow', { defaultValue: 'Refresh now' })}
          title={t('autoRefresh.refreshNow', { defaultValue: 'Refresh now' })}
        >
          <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
        </Button>
        <ViewToggle value={viewMode} onChange={setViewMode} />
      </div>
    </div>
  )
}

function AdminRoleEmptyResults({ isEmpty, isSearchEmpty }: { isEmpty: boolean; isSearchEmpty: boolean }) {
  const { t } = useTranslation()
  return <>
    {isEmpty && (
      <Card className="mb-12">
        <CardContent className="p-8 text-center">
          <div className="space-y-4">
            <h3 className="text-lg font-semibold">{t('adminRoles.empty', { defaultValue: 'No roles' })}</h3>
            <p className="text-muted-foreground mx-auto max-w-2xl">
              {t('adminRoles.emptyDescription', { defaultValue: 'Create a role to assign granular permissions, limits, features, and access restrictions to admins.' })}
            </p>
          </div>
        </CardContent>
      </Card>
    )}

    {isSearchEmpty && (
      <Card className="mb-12">
        <CardContent className="p-8 text-center">
          <div className="space-y-4">
            <h3 className="text-lg font-semibold">{t('noResults', { defaultValue: 'No results' })}</h3>
            <p className="text-muted-foreground mx-auto max-w-2xl">{t('adminRoles.noSearchResults', { defaultValue: 'No roles match your search.' })}</p>
          </div>
        </CardContent>
      </Card>
    )}
  </>
}

function AdminRoleResults({
  viewMode, filteredRoles, isCurrentlyLoading, selectedRoleIds, setSelectedRoleIds, handleEdit, handleDuplicate, listColumns,
}: {
  viewMode: RoleViewMode; filteredRoles: AdminRoleResponse[]; isCurrentlyLoading: boolean; selectedRoleIds: number[]
  setSelectedRoleIds: (ids: number[]) => void
  handleEdit: (role: AdminRoleResponse, source?: HTMLElement | null) => void; handleDuplicate: (role: AdminRoleResponse) => void
  listColumns: ReturnType<typeof useAdminRolesListColumns>
}) {
  return viewMode === 'grid' ? (
          <ListGeneratorGrid
            data={filteredRoles}
            getRowId={role => role.id}
            isLoading={isCurrentlyLoading}
            loadingRows={6}
            className="gap-4"
            enableSelection
            injectSelectionProps
            isRowSelectable={role => !isProtectedRole(role)}
            selectedRowIds={selectedRoleIds}
            onSelectionChange={ids => setSelectedRoleIds(ids.map(id => Number(id)))}
            showEmptyState={false}
            renderItem={role => <AdminRoleCard role={role} onEdit={handleEdit} onDuplicate={handleDuplicate} />}
            renderSkeleton={i => (
              <Card key={i} className="px-4 py-5">
                <div className="flex items-center gap-2 sm:gap-3">
                  <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-5 w-24 sm:w-32" />
                    <Skeleton className="h-4 w-20 sm:w-24" />
                  </div>
                  <Skeleton className="h-8 w-8 shrink-0" />
                </div>
              </Card>
            )}
          />
        ) : (
          <ListGenerator
            data={filteredRoles}
            columns={listColumns}
            getRowId={role => role.id}
            isLoading={isCurrentlyLoading}
            loadingRows={6}
            className="gap-3"
            onRowClick={handleEdit}
            enableSelection
            isRowSelectable={role => !isProtectedRole(role)}
            selectedRowIds={selectedRoleIds}
            onSelectionChange={ids => setSelectedRoleIds(ids.map(id => Number(id)))}
            showEmptyState={false}
          />
        )
}

const rolePageSize = 25

function roleCatalogLookup(term: string, t: ReturnType<typeof useTranslation>['t']) {
  const trimmed = term.trim()
  const builtin = ['administrator', 'operator'].find(role => t('adminRoles.names.' + role).toLowerCase() === trimmed.toLowerCase())
  return builtin ?? trimmed
}

function useAdminRoleDirectory(t: ReturnType<typeof useTranslation>['t']) {
  const { search: searchQuery, debouncedSearch, setSearch } = useDebouncedSearch()
  const [offset, setOffset] = useState(0)
  const search = roleCatalogLookup(debouncedSearch ?? '', t)
  const query = useGetRoles({ limit: rolePageSize, offset, sort: 'created_at,id', search: search || undefined })
  const rolesData = query.isSuccess ? query.data : undefined
  const filteredRoles = rolesData?.roles || []
  const isCurrentlyLoading = query.isPending
  const empty = !!rolesData && filteredRoles.length === 0
  const setSearchQuery = (text: string) => { setOffset(0); setSearch(text) }
  return {
    query, rolesData, filteredRoles, searchQuery, setSearchQuery, offset, setOffset,
    isCurrentlyLoading, isEmpty: empty && !search && !offset, isSearchEmpty: empty && !!search,
  }
}

export default function AdminRolesList({ isDialogOpen, onOpenChange, restoreFocus }: AdminRolesListProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const [viewMode, setViewMode] = usePersistedViewMode('view-mode:admin-roles')
  const [selectedRoleIds, setSelectedRoleIds] = useState<number[]>([])
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)

  const model = useAdminRoleDirectory(t)
  const { rolesData, filteredRoles, offset, setOffset, isEmpty, isSearchEmpty, isCurrentlyLoading } = model
  const { isError, isFetching, refetch } = model.query

  const { form, editingRole, isReadOnly, handleEdit, handleDuplicate, handleDialogChange, handleBulkDelete, isDeletingRoles } = useAdminRoleActions({
    roles: rolesData?.roles,
    onOpenChange,
  })

  const handleRefresh = async () => {
    await refetch()
  }

  const listColumns = useAdminRolesListColumns({ onEdit: handleEdit, onDuplicate: handleDuplicate })

  const clearSelection = () => setSelectedRoleIds([])

  const deletableSelectedIds = useMemo(() => {
    const map = new Map((rolesData?.roles || []).map(role => [role.id, role]))
    return selectedRoleIds.filter(id => {
      const role = map.get(id)
      return role && !isProtectedRole(role)
    })
  }, [rolesData?.roles, selectedRoleIds])

  const bulkActions: BulkActionItem[] =
    deletableSelectedIds.length > 0
      ? [
          {
            key: 'delete',
            label: t('delete', { defaultValue: 'Delete' }),
            icon: Trash2,
            onClick: () => setConfirmBulkDelete(true),
            direct: true,
            destructive: true,
          },
        ]
      : []

  return (
    <div className={cn('w-full flex-1 space-y-4', dir === 'rtl' && 'rtl')}>
      <AdminRolesToolbar {...{ dir, handleRefresh, isFetching, viewMode, setViewMode }} searchQuery={model.searchQuery}
        setSearchQuery={text => { clearSelection(); setConfirmBulkDelete(false); model.setSearchQuery(text) }} />

      <BulkActionsBar selectedCount={deletableSelectedIds.length} onClear={clearSelection} actions={bulkActions} />

      {isError && <CatalogReadFailure retry={handleRefresh} busy={isFetching} />}
      <AdminRoleEmptyResults isEmpty={isEmpty} isSearchEmpty={isSearchEmpty} />

      {!isError && (isCurrentlyLoading || filteredRoles.length > 0) && <AdminRoleResults
        {...{ viewMode, filteredRoles, isCurrentlyLoading, selectedRoleIds, setSelectedRoleIds, handleEdit, handleDuplicate, listColumns }}
      />}

      <BoundedPageNavigation limit={rolePageSize} offset={offset} total={rolesData?.total ?? 0}
        onOffset={value => { clearSelection(); setConfirmBulkDelete(false); setOffset(value) }} busy={isFetching} />
      <AdminRoleModal isDialogOpen={isDialogOpen} onSaved={() => handleDialogChange(false)} restoreFocus={restoreFocus} form={form} editingRole={!!editingRole} editingRoleId={editingRole?.id} readOnly={isReadOnly} />

      <BulkActionAlertDialog
        open={confirmBulkDelete && !isError && deletableSelectedIds.length > 0}
        onOpenChange={setConfirmBulkDelete}
        title={t('adminRoles.bulkDeleteTitle', { defaultValue: 'Delete selected roles' })}
        description={t('adminRoles.bulkDeletePrompt', {
          count: deletableSelectedIds.length,
          defaultValue: 'Are you sure you want to delete {{count}} selected roles? This action cannot be undone.',
        })}
        actionLabel={t('delete', { defaultValue: 'Delete' })}
        onConfirm={() =>
          handleBulkDelete(deletableSelectedIds, () => {
            clearSelection()
            setConfirmBulkDelete(false)
          })
        }
        isPending={isDeletingRoles}
        destructive
      />
    </div>
  )
}
