import { useTranslation } from 'react-i18next'
import { Plus } from 'lucide-react'
import {
  ApiKeyAdvanceSearchModal, ApiKeyDeleteDialog, ApiKeyFilters, ApiKeyModal, ApiKeyRevokeDialog, ApiKeySecretDialog, ApiKeysTable,
} from '@/features/manage-api-keys'
import type { APIKeyStatus } from '@/shared/api/generated'
import { BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { Card, CardContent } from '@/shared/ui/card'
import PageHeader from '@/shared/ui/page-header'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { CatalogReadFailure } from '@/shared/ui/catalog-read-failure'
import { Separator } from '@/shared/ui/separator'
import { useApiKeyDirectory } from '../model/use-api-key-directory'

export default function ApiKeysPage() {
  const { t } = useTranslation()
  const directory = useApiKeyDirectory()
  const {
    apiKeys, bulkActions, canCreateApiKeys, canDeleteApiKeys, canUpdateApiKeys,
    clearSelection, filters, handleClearAdvanceSearch, handleEdit, isCurrentlyLoading, isEmpty, isFetching, isSearchEmpty,
    openCreate, refetch, search, page, total, isError, selectedApiKeyIds, selectedCount, setFilters, setIsAdvanceSearchOpen,
    setKeyToDelete, setKeyToRevoke, setSearch, setSelectedApiKeyIds, setViewMode, viewMode,
  } = directory

  return (
    <div className="flex w-full flex-col items-start gap-2">
      <div className="w-full transform-gpu">
        <PageHeader
          title="apiKeys.title"
          description="apiKeys.description"
          buttonIcon={canCreateApiKeys ? Plus : undefined}
          buttonText={canCreateApiKeys ? 'apiKeys.createKey' : undefined}
          onButtonClick={canCreateApiKeys ? openCreate : undefined}
        />
        <Separator />
      </div>

      <div className="w-full p-4">
        <div
          className="flex flex-col gap-4 transform-gpu"
        >
          <ApiKeyFilters
            search={search}
            onSearchChange={value => { clearSelection(); page.move(0); setSearch(value) }}
            isFetching={isFetching}
            onRefresh={() => refetch()}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            filters={{
              status: filters.status?.[0],
            }}
            onFilterChange={(newFilters) => {
              clearSelection()
              page.move(0)
              if (!Object.keys(newFilters).length) {
                handleClearAdvanceSearch()
              } else {
                setFilters(prev => ({ ...prev, ...newFilters, status: newFilters.status ? [newFilters.status as APIKeyStatus] : undefined }))
              }
            }}
            onAdvanceSearchOpen={() => setIsAdvanceSearchOpen(true)}
          />

          {canDeleteApiKeys && !isError && <BulkActionsBar selectedCount={selectedCount} onClear={clearSelection} actions={bulkActions} />}

          {isError && <CatalogReadFailure retry={() => void refetch()} busy={isFetching} />}
          {(isCurrentlyLoading || apiKeys.length > 0) && (
            <ApiKeysTable
              onEdit={handleEdit}
              onDelete={setKeyToDelete}
              onRevoke={setKeyToRevoke}
              isCardView={viewMode === 'grid'}
              apiKeys={apiKeys}
              isLoading={isCurrentlyLoading}
              canUpdate={canUpdateApiKeys}
              canDelete={canDeleteApiKeys}
              enableSelection={canDeleteApiKeys}
              selectedRowIds={selectedApiKeyIds}
              onSelectionChange={setSelectedApiKeyIds}
            />
          )}

          <BoundedPageNavigation limit={page.limit} offset={page.offset} total={total}
            onOffset={value => { clearSelection(); page.move(value) }} busy={isFetching} />
          {isEmpty && (
            <Card className="mb-12">
              <CardContent className="p-8 text-center">
                <div className="space-y-4">
                  <h3 className="text-lg font-semibold">{t('apiKeys.noKeys', { defaultValue: 'No API keys configured' })}</h3>
                  <p className="text-muted-foreground mx-auto max-w-2xl">
                    {t('apiKeys.noKeysDescription', { defaultValue: 'Create an API key to allow programmatic access.' })}
                  </p>
                </div>
              </CardContent>
            </Card>
          )}

          {isSearchEmpty && (
            <Card className="mb-12">
              <CardContent className="p-8 text-center">
                <div className="space-y-4">
                  <h3 className="text-lg font-semibold">{t('noResults')}</h3>
                  <p className="text-muted-foreground mx-auto max-w-2xl">
                    {t('apiKeys.noSearchResults', { defaultValue: 'No API keys match your search criteria. Try adjusting your search terms or filters.' })}
                  </p>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      <ApiKeyDirectoryDialogs directory={directory} />
    </div>
  )
}

function ApiKeyDirectoryDialogs({ directory }: { directory: ReturnType<typeof useApiKeyDirectory> }) {
  const { t } = useTranslation()
  const {
    canCreateApiKeys, canUpdateApiKeys, isModalOpen, setIsModalOpen, editingApiKey,
    isAdvanceSearchOpen, setIsAdvanceSearchOpen, advanceSearchForm, handleAdvanceSearchSubmit,
    keyToDelete, setKeyToDelete, handleDelete, deleteMutation, keyToRevoke, setKeyToRevoke, handleRevoke, revokeMutation,
    newReissuedKey, copied, copyToClipboard, setNewReissuedKey, setCopied, confirmBulkDelete,
    setConfirmBulkDelete, selectedCount, handleBulkDelete, bulkDeleteMutation,
  } = directory
  return <>
    {(canCreateApiKeys || canUpdateApiKeys) && (
      <ApiKeyModal
        isDialogOpen={isModalOpen}
        onOpenChange={setIsModalOpen}
        editingApiKey={editingApiKey}
      />
    )}

    <ApiKeyAdvanceSearchModal
      isDialogOpen={isAdvanceSearchOpen}
      onOpenChange={setIsAdvanceSearchOpen}
      form={advanceSearchForm}
      onSubmit={values => { directory.clearSelection(); directory.page.move(0); handleAdvanceSearchSubmit(values) }}
    />

    <ApiKeyDeleteDialog
      apiKey={keyToDelete}
      onOpenChange={open => {
        if (!open) setKeyToDelete(null)
      }}
      onConfirm={handleDelete}
      isPending={deleteMutation.isPending}
    />

    <ApiKeyRevokeDialog
      apiKey={keyToRevoke}
      onOpenChange={open => {
        if (!open) setKeyToRevoke(null)
      }}
      onConfirm={handleRevoke}
      isPending={revokeMutation.isPending}
    />

    <ApiKeySecretDialog
      apiKey={newReissuedKey}
      copied={copied}
      onCopy={copyToClipboard}
      onOpenChange={open => {
        if (!open) {
          setNewReissuedKey(null)
          setCopied(false)
        }
      }}
    />

    <BulkActionAlertDialog
      open={confirmBulkDelete}
      onOpenChange={setConfirmBulkDelete}
      title={t('apiKeys.bulkDeleteTitle', { defaultValue: 'Delete selected API keys' })}
      description={t('apiKeys.bulkDeletePrompt', {
        count: selectedCount,
        defaultValue: 'Are you sure you want to delete {{count}} selected API keys? This action cannot be undone.',
      })}
      actionLabel={t('delete')}
      onConfirm={handleBulkDelete}
      isPending={bulkDeleteMutation.isPending}
      destructive
    />
  </>
}
