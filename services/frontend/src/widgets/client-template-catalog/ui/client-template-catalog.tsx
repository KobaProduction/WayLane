import { CatalogReadFailure } from '@/shared/ui/catalog-read-failure'
import { Skeleton } from '@/shared/ui/skeleton'
import { Card, CardContent } from '@/shared/ui/card'
import { useTranslation } from 'react-i18next'
import { SearchViewToolbar } from '@/shared/ui/search-view-toolbar'
import { ListGenerator } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { ClientTemplateCard, ClientTemplateModal, useClientTemplatesListColumns, type ClientTemplateCatalogModel } from '@/features/manage-client-templates'

function CatalogBulkActions({ model }: { model: ClientTemplateCatalogModel }) {
  const { isError, canDeleteTemplates, clearSelection, selectedTemplateIds, setBulkAction } = model
  return <>
        {!isError && canDeleteTemplates && (
          <BulkActionsBar selectedCount={selectedTemplateIds.length} onClear={clearSelection} onDelete={selectedTemplateIds.length > 0 ? () => setBulkAction('delete') : undefined} />
        )}
  </>
}

function CatalogEmptyStates({ model }: { model: ClientTemplateCatalogModel }) {
  const { t } = useTranslation()
  const { isCurrentlyLoading, isEmpty, isSearchEmpty, isError, refetch, isFetching } = model
  if (isError) return <CatalogReadFailure retry={() => void refetch()} busy={isFetching} />
  return <>
        {isEmpty && !isCurrentlyLoading && (
          <Card className="mb-12">
            <CardContent className="p-8 text-center">
              <div className="space-y-4">
                <h3 className="text-lg font-semibold">{t('clientTemplates.noTemplates', { defaultValue: 'No client templates' })}</h3>
                <p className="text-muted-foreground mx-auto max-w-2xl">
                  {t('clientTemplates.noTemplatesDescription', { defaultValue: 'Create a client template to customize subscription output formats.' })}
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {isSearchEmpty && !isCurrentlyLoading && (
          <Card className="mb-12">
            <CardContent className="p-8 text-center">
              <div className="space-y-4">
                <h3 className="text-lg font-semibold">{t('noResults')}</h3>
                <p className="text-muted-foreground mx-auto max-w-2xl">{t('clientTemplates.noSearchResults', { defaultValue: 'No client templates match your search.' })}</p>
              </div>
            </CardContent>
          </Card>
        )}
  </>
}

function CatalogRows({ model }: { model: ClientTemplateCatalogModel }) {
  const { canCreateTemplates, canDeleteTemplates, canUpdateTemplates, filteredTemplates, handleEdit, isCurrentlyLoading, selectedTemplateIds, setSelectedTemplateIds, viewMode } = model
  const listColumns = useClientTemplatesListColumns({
    onEdit: handleEdit,
    canCreate: canCreateTemplates,
    canUpdate: canUpdateTemplates,
    canDelete: canDeleteTemplates,
  })
  return <>
        {(isCurrentlyLoading || filteredTemplates.length > 0) &&
          (viewMode === 'grid' ? (
            <ListGeneratorGrid
              data={filteredTemplates}
              getRowId={template => template.id}
              isLoading={isCurrentlyLoading}
              loadingRows={6}
              className="gap-4"
              gridClassName=""
              gridStyle={{ animationDuration: '500ms', animationDelay: '100ms', animationFillMode: 'both' }}
              enableSelection={canDeleteTemplates}
              injectSelectionProps={canDeleteTemplates}
              selectedRowIds={selectedTemplateIds}
              onSelectionChange={ids => setSelectedTemplateIds(ids.map(id => Number(id)))}
              isRowSelectable={template => !template.is_system}
              showEmptyState={false}
              renderItem={template => <ClientTemplateCard onEdit={handleEdit} template={template} canCreate={canCreateTemplates} canUpdate={canUpdateTemplates} canDelete={canDeleteTemplates} />}
              renderSkeleton={i => (
                <Card key={i} className="px-4 py-5 sm:px-5 sm:py-6">
                  <div className="flex items-start justify-between gap-2 sm:gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-x-2">
                        <Skeleton className="h-5 w-24 sm:w-32" />
                      </div>
                      <div className="mt-2">
                        <Skeleton className="h-4 w-16" />
                      </div>
                    </div>
                    <Skeleton className="h-8 w-8 shrink-0" />
                  </div>
                </Card>
              )}
            />
          ) : (
            <ListGenerator
              data={filteredTemplates}
              columns={listColumns}
              getRowId={template => template.id}
              isLoading={isCurrentlyLoading}
              loadingRows={6}
              className="gap-3"
              onRowClick={canUpdateTemplates ? handleEdit : undefined}
              enableSelection={canDeleteTemplates}
              selectedRowIds={selectedTemplateIds}
              onSelectionChange={ids => setSelectedTemplateIds(ids.map(id => Number(id)))}
              isRowSelectable={template => !template.is_system}
              showEmptyState={false}
            />
          ))}
  </>
}

function CatalogDialogs({ model }: { model: ClientTemplateCatalogModel }) {
  const { t } = useTranslation()
  const { bulkAction, canCreateTemplates, canDeleteTemplates, canUpdateTemplates, finishClose, editingTemplate, form, isDialogOpen, selectedTemplateIds, setBulkAction, bulkDeletePending, handleBulkDelete } = model
  return <>
      {(canCreateTemplates || canUpdateTemplates) && (
        <ClientTemplateModal
          isDialogOpen={isDialogOpen}
          onSaved={finishClose}
          restoreFocus={model.restoreFocus}
          form={form}
          editingTemplate={!!editingTemplate}
          editingTemplateId={editingTemplate?.id}
        />
      )}
      {canDeleteTemplates && (
        <BulkActionAlertDialog
          open={bulkAction === 'delete'}
          onOpenChange={open => setBulkAction(open ? 'delete' : null)}
          title={t('clientTemplates.bulkDeleteTitle', { defaultValue: 'Delete Selected Client Templates' })}
          description={t('clientTemplates.bulkDeletePrompt', {
            count: selectedTemplateIds.length,
            defaultValue: 'Are you sure you want to delete {{count}} selected client templates? This action cannot be undone.',
          })}
          actionLabel={t('delete')}
          onConfirm={handleBulkDelete}
          isPending={bulkDeletePending}
          destructive
        />
      )}
  </>
}

export function ClientTemplateCatalog({ model }: { model: ClientTemplateCatalogModel }) {
  const { t } = useTranslation()
  const create = model.canCreateTemplates ? { label: t('clientTemplates.addTemplate'), onClick: model.openCreate } : undefined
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
