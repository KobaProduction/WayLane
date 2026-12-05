import { CoreResponse, CoreResponseList, getGetAllCoresQueryKey, useBulkDeleteCores, useReorderCoreConfigs } from '@/service/api'
import Core from './core'
import { lazy, Suspense, useState, useEffect, useMemo, useCallback } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { queryClient } from '@/utils/query-client'
import useDirDetection from '@/hooks/use-dir-detection'
import { Skeleton } from '@/components/ui/skeleton'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { RefreshCw, Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import ViewToggle from '@/components/common/view-toggle'
import { ListGenerator } from '@/components/common/list-generator'
import { ListGeneratorGrid } from '@/components/common/list-generator-grid'
import { useCoresListColumns } from '@/features/nodes/components/cores/use-cores-list-columns'
import { usePersistedViewMode } from '@/hooks/use-persisted-view-mode'
import { BulkActionsBar } from '@/components/common/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/components/common/bulk-action-alert-dialog'
import { useNavigate } from 'react-router'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { coreConfigFormDefaultValues, coreConfigFormSchema, type CoreBackendType, type CoreConfigFormValues } from '@/features/nodes/forms/core-config-form'
import { getCoresListUseConfigModal } from '@/utils/dashboardPreferenceStorage'
import { closestCenter, DndContext, DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { SortableGridItem } from '@/components/common/sortable-grid-item'
import { availableConfigurationSelection, filterConfigurations } from './configuration-catalog'

const CoreConfigModal = lazy(() => import('@/features/nodes/dialogs/core-config-modal'))

interface CoresProps {
  cores: CoreResponse[]
  catalogState: 'loading' | 'error' | 'ready'
  isFetching: boolean
  onRefresh: () => void
  onDuplicateCore?: (coreId: number | string) => void
  onDeleteCore?: (coreName: string, coreId: number) => void
  canCreate?: boolean
  canUpdate?: boolean
  canDelete?: boolean
}

export default function Cores({ cores, catalogState, isFetching, onRefresh, onDuplicateCore, onDeleteCore, canCreate = true, canUpdate = true, canDelete = true }: CoresProps) {
  const navigate = useNavigate()
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = usePersistedViewMode('view-mode:cores', 'list')
  const [selectedCoreIds, setSelectedCoreIds] = useState<number[]>([])
  const [bulkAction, setBulkAction] = useState<'delete' | null>(null)
  const [isCoreConfigModalOpen, setIsCoreConfigModalOpen] = useState(false)
  const [isEditingCoreInModal, setIsEditingCoreInModal] = useState(false)
  const [editingCoreIdInModal, setEditingCoreIdInModal] = useState<number | undefined>(undefined)
  const coreConfigForm = useForm<CoreConfigFormValues>({
    resolver: zodResolver(coreConfigFormSchema),
    defaultValues: coreConfigFormDefaultValues,
  })
  const { t } = useTranslation()
  const bulkDeleteCoresMutation = useBulkDeleteCores()
  const reorderCoresMutation = useReorderCoreConfigs()
  const dir = useDirDetection()
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  const isLoading = catalogState === 'loading'
  const isReady = catalogState === 'ready'
  const effectiveSelection = useMemo(() => isReady ? availableConfigurationSelection(cores, selectedCoreIds) : [], [cores, isReady, selectedCoreIds])

  const selectionChanged = effectiveSelection.length !== selectedCoreIds.length

  useEffect(() => {
    if (selectionChanged) {
      setSelectedCoreIds(effectiveSelection)
      setBulkAction(null)
    }
  }, [selectionChanged, effectiveSelection])

  const openCoreConfigModalForCreate = useCallback(() => {
    if (!canCreate) return

    coreConfigForm.reset(coreConfigFormDefaultValues)
    setIsEditingCoreInModal(false)
    setEditingCoreIdInModal(undefined)
    setIsCoreConfigModalOpen(true)
  }, [canCreate, coreConfigForm])

  const openCoreConfigModalForEdit = useCallback(
    (core: CoreResponse) => {
      if (!canUpdate || !isReady) return

      coreConfigForm.reset({
        name: core.name,
        type: (core.type ?? 'xray') as CoreBackendType,
        config: JSON.stringify(core.config ?? {}, null, 2),
        fallback_id: core.fallbacks_inbound_tags ?? [],
        excluded_inbound_ids: core.exclude_inbound_tags ?? [],
        restart_nodes: false,
      })
      setEditingCoreIdInModal(core.id)
      setIsEditingCoreInModal(true)
      setIsCoreConfigModalOpen(true)
    },
    [canUpdate, coreConfigForm, isReady],
  )

  const handleCoreConfigModalOpenChange = useCallback((open: boolean) => {
    setIsCoreConfigModalOpen(open)
    if (!open) {
      setIsEditingCoreInModal(false)
      setEditingCoreIdInModal(undefined)
    }
  }, [])

  useEffect(() => {
    const handleOpenDialog = () => {
      if (!canCreate) return
      if (getCoresListUseConfigModal()) {
        openCoreConfigModalForCreate()
        return
      }
      navigate('/nodes/cores/new')
    }
    window.addEventListener('openCoreDialog', handleOpenDialog)
    return () => window.removeEventListener('openCoreDialog', handleOpenDialog)
  }, [canCreate, navigate, openCoreConfigModalForCreate])

  const coresList = cores
  const filteredCores = useMemo(() => isReady ? filterConfigurations(coresList, searchQuery) : [], [coresList, isReady, searchQuery])
  const isSortingDisabled = !isReady || isFetching || !canUpdate || !!searchQuery.trim() || reorderCoresMutation.isPending

  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    if (isSortingDisabled || !over || active.id === over.id) return

    const oldIndex = coresList.findIndex(core => core.id === active.id)
    const newIndex = coresList.findIndex(core => core.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return

    const reorderedCores = arrayMove(coresList, oldIndex, newIndex)
    const queryKey = getGetAllCoresQueryKey({})
    const previousResponse = queryClient.getQueryData<CoreResponseList>(queryKey)
    const cancelPendingQuery = queryClient.cancelQueries({ queryKey, exact: true }, { revert: false })

    // Keep the cache update synchronous with dnd-kit's drop event. Waiting before
    // this update lets the dragged card briefly snap back to its old position.
    queryClient.setQueryData<CoreResponseList>(queryKey, current => ({
      count: current?.count ?? reorderedCores.length,
      cores: reorderedCores,
    }))

    try {
      await cancelPendingQuery
      await reorderCoresMutation.mutateAsync({
        data: { ordered_ids: reorderedCores.map(core => core.id) },
      })
      toast.success(t('settings.cores.orderUpdated', { defaultValue: 'Core config order updated' }))
    } catch (error: any) {
      if (previousResponse) queryClient.setQueryData(queryKey, previousResponse)
      toast.error(t('settings.cores.orderUpdateFailed', { defaultValue: 'Failed to update core config order' }), {
        description: error?.data?.detail || error?.message,
      })
    } finally {
      queryClient.invalidateQueries({ queryKey: ['/api/cores'] })
    }
  }

  const handleRefreshClick = () => {
    onRefresh()
  }

  const clearSelection = () => {
    setSelectedCoreIds([])
  }

  const handleRowEdit = (core: CoreResponse) => {
    if (!canUpdate || !isReady) return

    if (getCoresListUseConfigModal()) {
      openCoreConfigModalForEdit(core)
      return
    }
    navigate(`/nodes/cores/${core.id}`)
  }

  const handleBulkDelete = async () => {
    if (!canDelete || !isReady || !effectiveSelection.length || selectionChanged || bulkDeleteCoresMutation.isPending) return

    try {
      const response = await bulkDeleteCoresMutation.mutateAsync({
        data: {
          ids: effectiveSelection,
        },
      })
      toast.success(t('success', { defaultValue: 'Success' }), {
        description: t('core.bulkDeleteSuccess', {
          count: response.count,
          defaultValue: '{{count}} cores deleted successfully.',
        }),
      })
      clearSelection()
      setBulkAction(null)
      queryClient.invalidateQueries({ queryKey: ['/api/cores'] })
      queryClient.invalidateQueries({ queryKey: ['/api/cores/simple'] })
    } catch (error: any) {
      toast.error(t('error', { defaultValue: 'Error' }), {
        description:
          error?.data?.detail ||
          error?.message ||
          t('core.bulkDeleteFailed', {
            defaultValue: 'Failed to delete selected cores.',
          }),
      })
    }
  }

  const listColumns = useCoresListColumns({
    onEdit: handleRowEdit,
    onDuplicate: canCreate ? onDuplicateCore : undefined,
    onDelete: canDelete ? onDeleteCore : undefined,
    canUpdate,
    canCreate,
    canDelete,
  })

  return (
    <div className={cn('flex w-full flex-col gap-4 pt-4', dir === 'rtl' && 'rtl')}>
      <div className="flex items-center gap-2 md:gap-3">
        <div className="relative min-w-0 flex-1 md:w-[calc(100%/3-10px)] md:flex-none" dir={dir}>
          <Search className={cn('absolute', dir === 'rtl' ? 'right-2' : 'left-2', 'text-muted-foreground top-1/2 h-4 w-4 -translate-y-1/2')} />
          <Input placeholder={t('search')} aria-label={t('search')} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className={cn('pr-10 pl-8', dir === 'rtl' && 'pr-8 pl-10')} />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label={t('clear')}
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
            onClick={handleRefreshClick}
            disabled={isFetching}
            className={cn('h-9 w-9 rounded-lg border', isFetching && 'opacity-70')}
            aria-label={t('autoRefresh.refreshNow')}
            title={t('autoRefresh.refreshNow')}
          >
            <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
          </Button>
          <ViewToggle value={viewMode} onChange={setViewMode} />
        </div>
      </div>
      {canDelete && isReady && effectiveSelection.length > 0 && <BulkActionsBar selectedCount={effectiveSelection.length} onClear={clearSelection} onDelete={() => setBulkAction('delete')} />}
      {catalogState === 'error' && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 px-4 py-3 text-sm">
          <span>{t('nodes.infrastructure.configurationLoadError')}</span>
          <Button variant="outline" size="sm" onClick={handleRefreshClick} disabled={isFetching}>{t('nodes.infrastructure.refresh')}</Button>
        </div>
      )}
      {isReady && filteredCores.length === 0 && (
        <div role="status" className="rounded-md border px-4 py-6 text-center text-sm text-muted-foreground">
          {t(cores.length ? 'nodes.infrastructure.configurationNoMatches' : 'nodes.infrastructure.configurationEmpty')}
          {cores.length > 0 && <Button className="ms-2" size="sm" variant="ghost" onClick={() => setSearchQuery('')}>{t('clear')}</Button>}
        </div>
      )}
      {(isLoading || (isReady && filteredCores.length > 0)) && (
        <DndContext sensors={isSortingDisabled ? [] : sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={filteredCores.map(core => core.id)} strategy={rectSortingStrategy}>
            {viewMode === 'grid' ? (
              <ListGeneratorGrid
                data={filteredCores}
                getRowId={core => core.id}
                isLoading={isLoading}
                loadingRows={6}
                className="gap-4"
                enableSelection={canDelete}
                injectSelectionProps={canDelete}
                selectedRowIds={effectiveSelection}
                onSelectionChange={ids => setSelectedCoreIds(ids.map(id => Number(id)))}
                showEmptyState={false}
                renderItem={core => (
                  <SortableGridItem id={core.id} disabled={isSortingDisabled}>
                    <Core
                      core={core}
                      onEdit={() => handleRowEdit(core)}
                      onDuplicate={canCreate && onDuplicateCore ? () => onDuplicateCore(core.id) : undefined}
                      onDelete={canDelete && onDeleteCore ? () => onDeleteCore(core.name, core.id) : undefined}
                      canUpdate={canUpdate}
                      canCreate={canCreate}
                      canDelete={canDelete}
                    />
                  </SortableGridItem>
                )}
                renderSkeleton={i => (
                  <Card key={i} className="px-4 py-5">
                    <div className="flex items-center gap-2 sm:gap-3">
                      <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
                      <Skeleton className="h-5 w-24 sm:w-32" />
                      <div className="ml-auto shrink-0">
                        <Skeleton className="h-8 w-8" />
                      </div>
                    </div>
                  </Card>
                )}
              />
            ) : (
              <ListGenerator
                data={filteredCores}
                columns={listColumns}
                getRowId={core => core.id}
                isLoading={isLoading}
                loadingRows={6}
                className="gap-3"
                onRowClick={canUpdate && isReady ? handleRowEdit : undefined}
                enableSelection={canDelete}
                selectedRowIds={effectiveSelection}
                onSelectionChange={ids => setSelectedCoreIds(ids.map(id => Number(id)))}
                showEmptyState={false}
                enableSorting={canUpdate}
                sortingDisabled={isSortingDisabled}
              />
            )}
          </SortableContext>
        </DndContext>
      )}

      {canDelete && isReady && !selectionChanged && effectiveSelection.length > 0 && (
        <BulkActionAlertDialog
          open={bulkAction === 'delete'}
          onOpenChange={open => setBulkAction(open ? 'delete' : null)}
          title={t('core.bulkDeleteTitle', { defaultValue: 'Delete Selected Cores' })}
          description={t('core.bulkDeletePrompt', {
            count: effectiveSelection.length,
            defaultValue: 'Are you sure you want to delete {{count}} selected cores? This action cannot be undone.',
          })}
          actionLabel={t('delete')}
          onConfirm={handleBulkDelete}
          isPending={bulkDeleteCoresMutation.isPending}
          destructive
        />
      )}

      {isCoreConfigModalOpen && (isEditingCoreInModal ? canUpdate : canCreate) && (
        <Suspense fallback={null}>
          <CoreConfigModal
            isDialogOpen={isCoreConfigModalOpen}
            onOpenChange={handleCoreConfigModalOpenChange}
            form={coreConfigForm}
            editingCore={isEditingCoreInModal}
            editingCoreId={editingCoreIdInModal}
            saveBlockedReason={isEditingCoreInModal && (!isReady || !cores.some(core => core.id === editingCoreIdInModal))
              ? t(isReady ? 'nodes.infrastructure.configurationMissing' : 'nodes.infrastructure.configurationLoadError') : undefined}
            onRetry={!isReady ? handleRefreshClick : undefined}
            isRetrying={isFetching}
          />
        </Suspense>
      )}
    </div>
  )
}
