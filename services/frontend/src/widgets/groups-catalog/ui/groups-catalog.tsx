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
  const { isCurrentlyLoading, isEmpty, isSearchEmpty } = model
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

function CatalogRows({ model }: { model: GroupCatalogModel }) {
  const { canDeleteGroups, canUpdateGroups, canUseBulkSelection, filteredGroups, handleEdit, handleToggleStatus, isCurrentlyLoading, isEmpty, isSearchEmpty, selectedGroupIds, setSelectedGroupIds, viewMode } = model
  const listColumns = useGroupsListColumns({
    onEdit: handleEdit,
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
            renderItem={group => <ManagedGroupCard group={group} onEdit={handleEdit} onToggleStatus={handleToggleStatus} canUpdate={canUpdateGroups} canDelete={canDeleteGroups} />}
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
            onRowClick={canUpdateGroups ? handleEdit : undefined}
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

export function GroupsCatalog({ isDialogOpen, onOpenChange }: GroupsListProps) {
  const dir = useDirDetection()
  const model = useGroupCatalog(onOpenChange)
  return (
    <div className={cn('w-full flex-1 space-y-4', dir === 'rtl' && 'rtl')}>
        <SearchViewToolbar controls={model} onRefresh={model.handleRefresh} />
        <CatalogBulkActions model={model} />
        <CatalogEmptyStates model={model} />
        <CatalogRows model={model} />
      <CatalogDialogs model={model} isDialogOpen={isDialogOpen} />
    </div>
  )
}
