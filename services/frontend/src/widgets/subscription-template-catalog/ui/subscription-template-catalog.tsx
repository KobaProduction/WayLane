import { CatalogReadFailure } from '@/shared/ui/catalog-read-failure'
import { Skeleton } from '@/shared/ui/skeleton'
import { Card, CardContent } from '@/shared/ui/card'
import { useTranslation } from 'react-i18next'
import { Power, PowerOff, Trash2 } from 'lucide-react'
import { SearchViewToolbar } from '@/shared/ui/search-view-toolbar'
import { ListGenerator } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { BulkActionItem, BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { SubscriptionTemplateCard, SubscriptionTemplateModal, useSubscriptionTemplatesListColumns, type SubscriptionTemplateCatalogModel } from '@/features/manage-subscription-templates'

const bulkIcons = { delete: Trash2, enable: Power, disable: PowerOff }

function bulkItem(key: keyof typeof bulkIcons, label: string, select: SubscriptionTemplateCatalogModel['setBulkAction']): BulkActionItem {
  return {
    key, label, icon: bulkIcons[key], onClick: () => select(key),
    ...(key === 'delete' ? { direct: true, destructive: true } : {}),
  }
}

function useBulkActions(model: SubscriptionTemplateCatalogModel): BulkActionItem[] {
  const { t } = useTranslation()
  const { selectedCount, setBulkAction } = model
  const { canDeleteTemplates, canUpdateTemplates } = model
  if (!selectedCount) return []
  const actions: BulkActionItem[] = []
  if (canDeleteTemplates) actions.push(bulkItem('delete', t('delete'), setBulkAction))
  if (canUpdateTemplates) actions.push(bulkItem('enable', t('enable'), setBulkAction))
  if (canUpdateTemplates) actions.push(bulkItem('disable', t('disable'), setBulkAction))
  return actions
}

function CatalogBulkActions({ model }: { model: SubscriptionTemplateCatalogModel }) {
  const { isError, canUseBulkSelection, clearSelection, selectedCount } = model
  const bulkActions = useBulkActions(model)
  return <>
        {!isError && canUseBulkSelection && <BulkActionsBar selectedCount={selectedCount} onClear={clearSelection} actions={bulkActions} />}
  </>
}

function CatalogEmptyStates({ model }: { model: SubscriptionTemplateCatalogModel }) {
  const { t } = useTranslation()
  const { isCurrentlyLoading, isEmpty, isSearchEmpty, isError, refetch, isFetching } = model
  if (isError) return <CatalogReadFailure retry={() => void refetch()} busy={isFetching} />
  return <>
        {isEmpty && !isCurrentlyLoading && (
          <Card className="mb-12">
            <CardContent className="p-8 text-center">
              <div className="space-y-4">
                <h3 className="text-lg font-semibold">{t('templates.noTemplates')}</h3>
                <p className="text-muted-foreground mx-auto max-w-2xl">{t('templates.noTemplatesDescription')}</p>
              </div>
            </CardContent>
          </Card>
        )}
        {isSearchEmpty && !isCurrentlyLoading && (
          <Card className="mb-12">
            <CardContent className="p-8 text-center">
              <div className="space-y-4">
                <h3 className="text-lg font-semibold">{t('noResults')}</h3>
                <p className="text-muted-foreground mx-auto max-w-2xl">{t('templates.noSearchResults')}</p>
              </div>
            </CardContent>
          </Card>
        )}
  </>
}

function CatalogRows({ model }: { model: SubscriptionTemplateCatalogModel }) {
  const { canCreateTemplates, canDeleteTemplates, canUpdateTemplates, canUseBulkSelection, filteredTemplates, handleEdit, isCurrentlyLoading, selectedTemplateIds, setSelectedTemplateIds, viewMode, handleToggleStatus } = model
  const listColumns = useSubscriptionTemplatesListColumns({
    onEdit: handleEdit,
    onToggleStatus: handleToggleStatus,
    canCreate: canCreateTemplates,
    canUpdate: canUpdateTemplates,
    canDelete: canDeleteTemplates,
  })
  return <>
        {(isCurrentlyLoading || (filteredTemplates && filteredTemplates.length > 0)) &&
          (viewMode === 'grid' ? (
            <ListGeneratorGrid
              data={filteredTemplates || []}
              getRowId={template => template.id}
              isLoading={isCurrentlyLoading}
              loadingRows={6}
              className="gap-4"
              gridClassName=""
              gridStyle={{ animationDuration: '500ms', animationDelay: '100ms', animationFillMode: 'both' }}
              enableSelection={canUseBulkSelection}
              injectSelectionProps={canUseBulkSelection}
              selectedRowIds={selectedTemplateIds}
              onSelectionChange={ids => setSelectedTemplateIds(ids.map(id => Number(id)))}
              showEmptyState={false}
              renderItem={template => (
                <SubscriptionTemplateCard
                  onEdit={handleEdit}
                  template={template}
                  onToggleStatus={handleToggleStatus}
                  canCreate={canCreateTemplates}
                  canUpdate={canUpdateTemplates}
                  canDelete={canDeleteTemplates}
                />
              )}
              renderSkeleton={i => (
                <Card key={i} className="px-4 py-5 sm:px-5 sm:py-6">
                  <div className="flex items-start justify-between gap-2 sm:gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-x-2">
                        <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
                        <Skeleton className="h-5 w-24 sm:w-32" />
                      </div>
                      <div className="space-y-2">
                        <Skeleton className="h-4 w-32 sm:w-40 md:w-48" />
                        <Skeleton className="h-4 w-28 sm:w-36 md:w-40" />
                      </div>
                    </div>
                    <Skeleton className="h-8 w-8 shrink-0" />
                  </div>
                </Card>
              )}
            />
          ) : (
            <ListGenerator
              data={filteredTemplates || []}
              columns={listColumns}
              getRowId={template => template.id}
              isLoading={isCurrentlyLoading}
              loadingRows={6}
              className="gap-3"
              onRowClick={canUpdateTemplates ? handleEdit : undefined}
              enableSelection={canUseBulkSelection}
              selectedRowIds={selectedTemplateIds}
              onSelectionChange={ids => setSelectedTemplateIds(ids.map(id => Number(id)))}
              showEmptyState={false}
            />
          ))}
  </>
}

function CatalogDialogs({ model }: { model: SubscriptionTemplateCatalogModel }) {
  const { bulkAction, canCreateTemplates, canUpdateTemplates, finishClose, editingSubscriptionTemplate, form, isDialogOpen, setBulkAction, activeBulkActionConfig } = model
  return <>
      {(canCreateTemplates || canUpdateTemplates) && (
        <SubscriptionTemplateModal
          isDialogOpen={isDialogOpen}
          onSaved={finishClose}
          restoreFocus={model.restoreFocus}
          form={form}
          editingSubscriptionTemplate={!!editingSubscriptionTemplate}
          editingSubscriptionTemplateId={editingSubscriptionTemplate?.id}
          editingSubscriptionTemplateDataLimit={editingSubscriptionTemplate?.data_limit}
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

export function SubscriptionTemplateCatalog({ model }: { model: SubscriptionTemplateCatalogModel }) {
  const { t } = useTranslation()
  const create = model.canCreateTemplates ? { label: t('templates.addTemplate'), onClick: model.openCreate } : undefined
  return (
    <div className="flex w-full flex-col items-start gap-2">
      <div className="w-full flex-1 space-y-4 px-4">
        <SearchViewToolbar controls={model} onRefresh={model.refetch} action={create} topPadding />
        <CatalogBulkActions model={model} />
        <CatalogRows model={model} />
        <CatalogEmptyStates model={model} />
      </div>
      <CatalogDialogs model={model} />
    </div>
  )
}
