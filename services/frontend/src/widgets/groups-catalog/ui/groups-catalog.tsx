import { useSearchParams } from 'react-router'
import { useGetGroup, type GroupResponse } from '@/shared/api/generated'
import { GroupInbounds } from '@/entities/group'
import { useAdmin, hasPermission } from '@/entities/administrator'
import { GroupSubscriptionMembers } from '@/features/subscriptions'
import { Button } from '@/shared/ui/button'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { useTranslation } from 'react-i18next'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Skeleton } from '@/shared/ui/skeleton'
import { Card, CardContent } from '@/shared/ui/card'
import { Power, PowerOff, Trash2 } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { SearchViewToolbar } from '@/shared/ui/search-view-toolbar'
import { ListGenerator } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { BulkActionItem, BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { GroupModal, ManagedGroupCard, useGroupCatalog, useGroupsListColumns } from '@/features/groups'

interface GroupsListProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean) => void
}

type GroupCatalogModel = ReturnType<typeof useGroupCatalog>
const bulkIcons = { delete: Trash2, enable: Power, disable: PowerOff }

function bulkItem(key: keyof typeof bulkIcons, label: string, select: GroupCatalogModel['setBulkAction']): BulkActionItem {
  return {
    key, label, icon: bulkIcons[key], onClick: () => select(key),
    ...(key === 'delete' ? { direct: true, destructive: true } : {}),
  }
}

function useBulkActions(model: GroupCatalogModel): BulkActionItem[] {
  const { t } = useTranslation()
  const { selectedCount, setBulkAction } = model
  const { canDeleteGroups, canUpdateGroups, enableEligibleCount, disableEligibleCount } = model
  if (!selectedCount) return []
  const actions: BulkActionItem[] = []
  if (canDeleteGroups) actions.push(bulkItem('delete', t('delete'), setBulkAction))
  if (canUpdateGroups && disableEligibleCount > 0) actions.push(bulkItem('disable', t('disable'), setBulkAction))
  if (canUpdateGroups && enableEligibleCount > 0) actions.push(bulkItem('enable', t('enable'), setBulkAction))
  return actions
}

function CatalogBulkActions({ model }: { model: GroupCatalogModel }) {
  const { canUseBulkSelection, clearSelection, selectedCount } = model
  const bulkActions = useBulkActions(model)
  return <>
      {canUseBulkSelection && <BulkActionsBar selectedCount={selectedCount} onClear={clearSelection} actions={bulkActions} />}
  </>
}

function CatalogEmptyStates({ model }: { model: GroupCatalogModel }) {
  const { t } = useTranslation()
  const { isCurrentlyLoading, isEmpty, isSearchEmpty, isError } = model
  if (isError) return <p role="alert">{t('subscriptionRequestFailed')}</p>
  return <>
      {isEmpty && !isCurrentlyLoading && (
        <Card className="mb-12">
          <CardContent className="p-8 text-center">
            <div className="space-y-4">
              <h3 className="text-lg font-semibold">{t('group.noGroups')}</h3>
              <p className="text-muted-foreground mx-auto max-w-2xl">{t('group.noGroupsDescription')}</p>
            </div>
          </CardContent>
        </Card>
      )}
      {isSearchEmpty && !isCurrentlyLoading && (
        <Card className="mb-12">
          <CardContent className="p-8 text-center">
            <div className="space-y-4">
              <h3 className="text-lg font-semibold">{t('noResults')}</h3>
              <p className="text-muted-foreground mx-auto max-w-2xl">{t('group.noSearchResults')}</p>
            </div>
          </CardContent>
        </Card>
      )}
  </>
}

function CatalogRows({ model, open }: { model: GroupCatalogModel; open: (group: GroupResponse) => void }) {
  const { canDeleteGroups, canUpdateGroups, canUseBulkSelection, filteredGroups, handleEdit, handleToggleStatus, isCurrentlyLoading, isEmpty, isSearchEmpty, selectedGroupIds, setSelectedGroupIds, viewMode } = model
  const listColumns = useGroupsListColumns({
    onEdit: handleEdit, onOpen: open,
    onToggleStatus: handleToggleStatus,
    canUpdate: canUpdateGroups,
    canDelete: canDeleteGroups,
  })
  return <>
      {(isCurrentlyLoading || (!isEmpty && !isSearchEmpty)) &&
        (viewMode === 'grid' ? (
          <ListGeneratorGrid
            data={filteredGroups || []}
            getRowId={group => group.id}
            isLoading={isCurrentlyLoading}
            loadingRows={6}
            className="gap-4"
            enableSelection={canUseBulkSelection}
            injectSelectionProps={canUseBulkSelection}
            selectedRowIds={selectedGroupIds}
            onSelectionChange={ids => setSelectedGroupIds(ids.map(id => Number(id)))}
            showEmptyState={false}
            renderItem={group => <ManagedGroupCard onOpen={open} group={group} onEdit={handleEdit} onToggleStatus={handleToggleStatus} canUpdate={canUpdateGroups} canDelete={canDeleteGroups} />}
            renderSkeleton={i => (
              <Card key={i} className="px-4 py-5">
                <div className="flex items-center gap-2 sm:gap-3">
                  <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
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
            data={filteredGroups || []}
            columns={listColumns}
            getRowId={group => group.id}
            isLoading={isCurrentlyLoading}
            loadingRows={6}
            className="gap-3"
            onRowClick={open}
            enableSelection={canUseBulkSelection}
            selectedRowIds={selectedGroupIds}
            onSelectionChange={ids => setSelectedGroupIds(ids.map(id => Number(id)))}
            showEmptyState={false}
          />
        ))}
  </>
}

function CatalogDialogs({ model, isDialogOpen }: { model: GroupCatalogModel; isDialogOpen: boolean }) {
  const { activeBulkActionConfig, bulkAction, canCreateGroups, canUpdateGroups, changeFormOpen, editingGroup, form, setBulkAction } = model
  return <>
      {(canCreateGroups || canUpdateGroups) && (
        <GroupModal
          isDialogOpen={isDialogOpen}
          onOpenChange={changeFormOpen}
          form={form}
          editingGroup={!!editingGroup}
          editingGroupId={editingGroup?.id}
        />
      )}
      {activeBulkActionConfig && (
        <BulkActionAlertDialog
          open={!!bulkAction}
          onOpenChange={open => setBulkAction(open ? bulkAction : null)}
          title={activeBulkActionConfig.title}
          description={activeBulkActionConfig.description}
          actionLabel={activeBulkActionConfig.actionLabel}
          onConfirm={activeBulkActionConfig.onConfirm}
          isPending={activeBulkActionConfig.isPending}
          destructive={activeBulkActionConfig.destructive}
        />
      )}
  </>
}

type GroupDisplay = { group: GroupResponse; onEdit?: (group: GroupResponse) => void }

function GroupIdentity({ group, onEdit }: GroupDisplay) {
  const { t } = useTranslation()
  return <header className="flex flex-wrap items-center justify-between gap-2">
    <div><h2 className="text-xl font-semibold">{group.name}</h2>
      <p className="text-muted-foreground text-sm">{t(group.is_disabled ? 'groupCatalog.status.disabled' : 'groupCatalog.status.active')}</p>
      <div className="mt-2"><GroupInbounds tags={group.inbound_tags} full /></div>
    </div>
    {onEdit && <Button variant="outline" onClick={() => onEdit(group)}>{t('editGroup')}</Button>}
  </header>
}

function GroupDetail({ id, back, onEdit }: { id: number; back: () => void; onEdit?: GroupDisplay['onEdit'] }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const group = useGetGroup(id, { query: { retry: false } })
  return <section className="space-y-4">
    <Button variant="outline" onClick={back}>{t('groups')}</Button>
    {group.isPending && <p role="status">{t('loading')}</p>}
    {group.isError && <p role="alert">{t('subscriptionRequestFailed')}</p>}
    {group.isSuccess && group.data.id === id && <>
      <GroupIdentity group={group.data} onEdit={onEdit} />
      {hasPermission(admin, 'subscriptions', 'read') &&
        <GroupSubscriptionMembers group={group.data} canEdit={hasPermission(admin, 'subscriptions', 'update')} />}
    </>}
  </section>
}

export function GroupsCatalog({ isDialogOpen, onOpenChange }: GroupsListProps) {
  const dir = useDirDetection()
  const [query, setQuery] = useSearchParams()
  const id = Number(query.get('group'))
  const detailOpen = Number.isSafeInteger(id) && id > 0
  const model = useGroupCatalog(onOpenChange, !detailOpen)
  const update = (key: number | null) => setQuery(previous => {
    const next = new URLSearchParams(previous)
    if (key) next.set('group', String(key)); else next.delete('group')
    return next
  })
  const { offset, limit, total, setOffset, clearSelection } = model
  const move = (offset: number) => { clearSelection(); setOffset(offset) }
  const controls = { ...model, setSearchQuery: (term: string) => { clearSelection(); model.setSearchQuery(term) } }
  return <div className={cn('w-full flex-1 space-y-4', dir === 'rtl' && 'rtl')}>
    {detailOpen
      ? <GroupDetail key={id} id={id} back={() => update(null)} onEdit={model.canUpdateGroups ? model.handleEdit : undefined} />
      : <>
          <SearchViewToolbar controls={controls} onRefresh={model.handleRefresh} />
          <CatalogBulkActions model={model} />
          <CatalogEmptyStates model={model} />
          <CatalogRows model={model} open={group => update(group.id)} />
          <BoundedPageNavigation {...{ offset, limit, total }} busy={model.isFetching} onOffset={move} />
        </>}
    <CatalogDialogs model={model} isDialogOpen={isDialogOpen} />
  </div>
}
