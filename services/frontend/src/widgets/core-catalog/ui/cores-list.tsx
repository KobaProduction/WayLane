import { CoreResponse, CoreResponseList, getGetAllCoresQueryKey, useBulkDeleteCores, useReorderCoreConfigs } from '@/shared/api/generated'
import Core from './core'
import { lazy, Suspense, useState, useEffect, useMemo, useCallback } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { queryClient } from '@/shared/lib/query-client'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Skeleton } from '@/shared/ui/skeleton'
import { Card } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { Button } from '@/shared/ui/button'
import { RefreshCw, Search, X } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import ViewToggle from '@/shared/ui/view-toggle'
import { ListGenerator } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { useCoresListColumns } from './use-cores-list-columns'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { useNavigate } from 'react-router'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { coreConfigFormDefaultValues, coreConfigFormSchema, type CoreBackendType, type CoreConfigFormValues } from '@/entities/core-config'
import { getCoresListUseConfigModal } from '@/shared/lib/dashboardPreferenceStorage'
import { closestCenter, DndContext, DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { SortableGridItem } from '@/shared/ui/sortable-grid-item'
import { availableConfigurationSelection, filterConfigurations } from '@/entities/core-config'

const CoreConfigModal = lazy(() => import('./core-config-modal'))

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


type Translate = ReturnType<typeof useTranslation>['t']
type CoreModalOptions = { canCreate: boolean; canUpdate: boolean; isReady: boolean }

function fillCatalogModal(core: CoreResponse): CoreConfigFormValues {
  return {
    name: core.name,
    type: (core.type ?? 'xray') as CoreBackendType,
    config: JSON.stringify(core.config ?? {}, null, 2),
    fallback_id: core.fallbacks_inbound_tags ?? [],
    excluded_inbound_ids: core.exclude_inbound_tags ?? [],
    restart_nodes: false,
  }
}

function useCatalogModalState() {
  const [isCoreConfigModalOpen, setIsCoreConfigModalOpen] = useState(false)
  const [isEditingCoreInModal, setIsEditingCoreInModal] = useState(false)
  const [editingCoreIdInModal, setEditingCoreIdInModal] = useState<number | undefined>(undefined)
  const coreConfigForm = useForm<CoreConfigFormValues>({
    resolver: zodResolver(coreConfigFormSchema),
    defaultValues: coreConfigFormDefaultValues,
  })

  return { isCoreConfigModalOpen, setIsCoreConfigModalOpen, isEditingCoreInModal, setIsEditingCoreInModal,
    editingCoreIdInModal, setEditingCoreIdInModal, coreConfigForm }
}

type CatalogModalState = ReturnType<typeof useCatalogModalState>

function useCatalogModalActions(state: CatalogModalState, { canCreate, canUpdate, isReady }: CoreModalOptions) {
  const { setIsCoreConfigModalOpen, setIsEditingCoreInModal, setEditingCoreIdInModal, coreConfigForm } = state
  const create = useCallback(() => {
    if (!canCreate) return
    coreConfigForm.reset(coreConfigFormDefaultValues)
    setIsEditingCoreInModal(false)
    setEditingCoreIdInModal(undefined)
    setIsCoreConfigModalOpen(true)
  }, [canCreate, coreConfigForm])
  const edit = useCallback((core: CoreResponse) => {
    if (!canUpdate || !isReady) return
    coreConfigForm.reset(fillCatalogModal(core))
    setEditingCoreIdInModal(core.id)
    setIsEditingCoreInModal(true)
    setIsCoreConfigModalOpen(true)
  }, [canUpdate, coreConfigForm, isReady])
  return { create, edit }
}

function useCatalogModalTransition(options: CoreModalOptions, modal: ReturnType<typeof useCatalogModalActions>) {
  const navigate = useNavigate()
  const { canCreate, canUpdate, isReady } = options
  const { create, edit } = modal
  useEffect(() => {
    const handleOpenDialog = () => {
      if (!canCreate) return
      if (getCoresListUseConfigModal()) create()
      else navigate('/nodes/cores/new')
    }
    window.addEventListener('openCoreDialog', handleOpenDialog)
    return () => window.removeEventListener('openCoreDialog', handleOpenDialog)
  }, [canCreate, navigate, create])
  return (core: CoreResponse) => {
    if (!canUpdate || !isReady) return
    if (getCoresListUseConfigModal()) edit(core)
    else navigate('/nodes/cores/' + core.id)
  }
}

function useCatalogModal(options: CoreModalOptions) {
  const state = useCatalogModalState()
  const mode = useCatalogModalActions(state, options)
  const handleRowEdit = useCatalogModalTransition(options, mode)
  const { setIsCoreConfigModalOpen, setIsEditingCoreInModal, setEditingCoreIdInModal } = state
  const handleCoreConfigModalOpenChange = useCallback((open: boolean) => {
    setIsCoreConfigModalOpen(open)
    if (!open) {
      setIsEditingCoreInModal(false)
      setEditingCoreIdInModal(undefined)
    }
  }, [])
  return { ...state, handleCoreConfigModalOpenChange, handleRowEdit }
}

type CatalogSelection = ReturnType<typeof useCatalogSelection>

function useCatalogSelection(cores: CoreResponse[], isReady: boolean) {
  const [selectedCoreIds, setSelectedCoreIds] = useState<number[]>([])
  const [bulkAction, setBulkAction] = useState<'delete' | null>(null)
  const effectiveSelection = useMemo(() => isReady ? availableConfigurationSelection(cores, selectedCoreIds) : [], [cores, isReady, selectedCoreIds])

  const selectionChanged = effectiveSelection.length !== selectedCoreIds.length

  useEffect(() => {
    if (selectionChanged) {
      setSelectedCoreIds(effectiveSelection)
      setBulkAction(null)
    }
  }, [selectionChanged, effectiveSelection])

  return { selectedCoreIds, setSelectedCoreIds, bulkAction, setBulkAction, effectiveSelection, selectionChanged,
    clearSelection: () => setSelectedCoreIds([]) }
}

function moveCatalogCache(reorderedCores: CoreResponse[]) {
  const queryKey = getGetAllCoresQueryKey({})
  const previousResponse = queryClient.getQueryData<CoreResponseList>(queryKey)
  const cancelPendingQuery = queryClient.cancelQueries({ queryKey, exact: true }, { revert: false })

  // Keep the cache update synchronous with dnd-kit's drop event. Waiting before
  // this update lets the dragged card briefly snap back to its old position.
  queryClient.setQueryData<CoreResponseList>(queryKey, current => ({
    count: current?.count ?? reorderedCores.length,
    cores: reorderedCores,
  }))


  return { queryKey, previousResponse, cancelPendingQuery }
}

async function commitCatalogOrder(reorderedCores: CoreResponse[], reorder: ReturnType<typeof useReorderCoreConfigs>, t: Translate) {
  const { queryKey, previousResponse, cancelPendingQuery } = moveCatalogCache(reorderedCores)
  try {
    await cancelPendingQuery
    await reorder.mutateAsync({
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

function useCoreCatalogSorting(coresList: CoreResponse[], isSortingAllowed: boolean, t: Translate) {
  const reorder = useReorderCoreConfigs()
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const isSortingDisabled = !isSortingAllowed || reorder.isPending
  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    if (isSortingDisabled || !over || active.id === over.id) return
    const oldIndex = coresList.findIndex(core => core.id === active.id)
    const newIndex = coresList.findIndex(core => core.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return
    await commitCatalogOrder(arrayMove(coresList, oldIndex, newIndex), reorder, t)
  }
  return { sensors, isSortingDisabled, handleDragEnd }
}

function notifyBulkDeleted(count: number, t: Translate) {
  toast.success(t('success', { defaultValue: 'Success' }), {
    description: t('core.bulkDeleteSuccess', { count, defaultValue: '{{count}} cores deleted successfully.' }),
  })
}

async function bulkDeleteCatalog(operation: ReturnType<typeof useBulkDeleteCores>, selection: CatalogSelection, t: Translate) {
  try {
    const response = await operation.mutateAsync({ data: { ids: selection.effectiveSelection } })
    notifyBulkDeleted(response.count, t)
    selection.clearSelection()
    selection.setBulkAction(null)
    void queryClient.invalidateQueries({ queryKey: ['/api/cores'] })
    void queryClient.invalidateQueries({ queryKey: ['/api/cores/simple'] })
  } catch (error: any) {
    toast.error(t('error', { defaultValue: 'Error' }), {
      description: error?.data?.detail || error?.message ||
        t('core.bulkDeleteFailed', { defaultValue: 'Failed to delete selected cores.' }),
    })
  }
}

function useCatalogBulkActions(selection: CatalogSelection, canBulkDelete: boolean, t: Translate) {
  const bulkDeleteCoresMutation = useBulkDeleteCores()
  async function handleBulkDelete() {
    if (!canBulkDelete || !selection.effectiveSelection.length || selection.selectionChanged || bulkDeleteCoresMutation.isPending) return
    await bulkDeleteCatalog(bulkDeleteCoresMutation, selection, t)
  }
  return { handleBulkDelete, pending: bulkDeleteCoresMutation.isPending }
}

type SearchControls = {
  searchQuery: string; setSearchQuery: (query: string) => void; viewMode: ReturnType<typeof usePersistedViewMode>[0];
  setViewMode: ReturnType<typeof usePersistedViewMode>[1]; dir: ReturnType<typeof useDirDetection>; t: Translate;
  handleRefreshClick: () => void; isFetching: boolean;
}

function CatalogSearchToolbar(props: SearchControls) {
  const { searchQuery, setSearchQuery, viewMode, setViewMode, dir, t, handleRefreshClick, isFetching } = props
  return <div className="flex items-center gap-2 md:gap-3">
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
}

type ResultsProps = Pick<CoresProps, 'onDeleteCore' | 'onDuplicateCore'> & {
  canCreate: boolean; canUpdate: boolean; canDelete: boolean; filteredCores: CoreResponse[]; isLoading: boolean; isReady: boolean;
  sorting: ReturnType<typeof useCoreCatalogSorting>; viewMode: SearchControls['viewMode'];
  selection: CatalogSelection; handleRowEdit: (core: CoreResponse) => void;
}

function CatalogGridRow({ core, options }: { core: CoreResponse; options: ResultsProps }) {
  const { canCreate, canUpdate, canDelete, onDuplicateCore, onDeleteCore, handleRowEdit, sorting } = options
  return <SortableGridItem id={core.id} disabled={sorting.isSortingDisabled}>
    <Core core={core} onEdit={() => handleRowEdit(core)}
      onDuplicate={canCreate && onDuplicateCore ? () => onDuplicateCore(core.id) : undefined}
      onDelete={canDelete && onDeleteCore ? () => onDeleteCore(core.name, core.id) : undefined}
      canUpdate={canUpdate} canCreate={canCreate} canDelete={canDelete} />
  </SortableGridItem>
}

function CatalogResults(options: ResultsProps) {
  const { canCreate, canUpdate, canDelete, onDuplicateCore, onDeleteCore, filteredCores, isLoading, isReady,
    sorting, viewMode, selection, handleRowEdit } = options
  const { sensors, isSortingDisabled, handleDragEnd } = sorting
  const { effectiveSelection, setSelectedCoreIds } = selection
  const listColumns = useCoresListColumns({
    onEdit: handleRowEdit,
    onDuplicate: canCreate ? onDuplicateCore : undefined,
    onDelete: canDelete ? onDeleteCore : undefined,
    canUpdate,
    canCreate,
    canDelete,
  })


  return <>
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
                renderItem={core => <CatalogGridRow core={core} options={options} />}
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

  </>
}

function CatalogNotices({ canDelete, isReady, selection, catalogState, t, handleRefreshClick, isFetching, filteredCores, cores, setSearchQuery }: {
  canDelete: boolean; isReady: boolean; selection: CatalogSelection; catalogState: CoresProps['catalogState']; t: Translate;
  handleRefreshClick: () => void; isFetching: boolean; filteredCores: CoreResponse[]; cores: CoreResponse[]; setSearchQuery: (next: string) => void;
}) {
  const { effectiveSelection, clearSelection, setBulkAction } = selection
  return <>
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
  </>
}

function CatalogBulkConfirmation({ canDelete, isReady, selection, bulk, t }: {
  canDelete: boolean; isReady: boolean; selection: CatalogSelection; bulk: ReturnType<typeof useCatalogBulkActions>; t: Translate;
}) {
  const { selectionChanged, effectiveSelection, bulkAction, setBulkAction } = selection
  const { handleBulkDelete, pending } = bulk
  return <>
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
          isPending={pending}
          destructive
        />
      )}

  </>
}

function CatalogConfigDialog({ modal, isReady, canUpdate, canCreate, cores, handleRefreshClick, isFetching, t }: {
  modal: ReturnType<typeof useCatalogModal>; isReady: boolean; canUpdate: boolean; canCreate: boolean;
  cores: CoreResponse[]; handleRefreshClick: () => void; isFetching: boolean; t: Translate;
}) {
  const { isCoreConfigModalOpen, isEditingCoreInModal, editingCoreIdInModal, handleCoreConfigModalOpenChange, coreConfigForm } = modal
  return <>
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
  </>
}


export default function Cores({ cores, catalogState, isFetching, onRefresh, onDuplicateCore, onDeleteCore, canCreate = true, canUpdate = true, canDelete = true }: CoresProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = usePersistedViewMode('view-mode:cores', 'list')
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isLoading = catalogState === 'loading'
  const isReady = catalogState === 'ready'
  const selection = useCatalogSelection(cores, isReady)
  const modal = useCatalogModal({ canCreate, canUpdate, isReady })
  const filteredCores = useMemo(() => isReady ? filterConfigurations(cores, searchQuery) : [], [cores, isReady, searchQuery])
  const sorting = useCoreCatalogSorting(cores, isReady && !isFetching && canUpdate && !searchQuery.trim(), t)
  const bulk = useCatalogBulkActions(selection, canDelete && isReady, t)
  return <div className={cn('flex w-full flex-col gap-4 pt-4', dir === 'rtl' && 'rtl')}>
    <CatalogSearchToolbar searchQuery={searchQuery} setSearchQuery={setSearchQuery} viewMode={viewMode}
      setViewMode={setViewMode} dir={dir} t={t} handleRefreshClick={onRefresh} isFetching={isFetching} />
    <CatalogNotices canDelete={canDelete} isReady={isReady} selection={selection} catalogState={catalogState} t={t}
      handleRefreshClick={onRefresh} isFetching={isFetching} filteredCores={filteredCores} cores={cores} setSearchQuery={setSearchQuery} />
    <CatalogResults canCreate={canCreate} canUpdate={canUpdate} canDelete={canDelete} filteredCores={filteredCores} isLoading={isLoading}
      isReady={isReady} sorting={sorting} viewMode={viewMode} selection={selection} handleRowEdit={modal.handleRowEdit}
      onDuplicateCore={onDuplicateCore} onDeleteCore={onDeleteCore} />
    <CatalogBulkConfirmation canDelete={canDelete} isReady={isReady} selection={selection} bulk={bulk} t={t} />
    <CatalogConfigDialog modal={modal} isReady={isReady} canUpdate={canUpdate} canCreate={canCreate}
      cores={cores} handleRefreshClick={onRefresh} isFetching={isFetching} t={t} />
  </div>
}
