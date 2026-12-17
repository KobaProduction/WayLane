import type { BaseHost } from '@/shared/api/generated'
import { Card, CardContent } from '@/shared/ui/card'
import { ListGenerator, type ListColumn } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { Skeleton } from '@/shared/ui/skeleton'
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type UniqueIdentifier } from '@dnd-kit/core'
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import type { useTranslation } from 'react-i18next'
import SortableHost from './sortable-host'

type HostRowsProps = {
  filteredHosts: BaseHost[]
  isCurrentlyLoading: boolean
  isSortingDisabled: boolean
  canUpdate: boolean
  canCreate: boolean
  selectedHostIds: number[]
  handleSelectionChange: (ids: (number | string)[]) => void
  handleEdit: (host: BaseHost) => void
  handleDuplicate: (host: BaseHost) => Promise<void>
  refresh: () => void
  columns: ListColumn<BaseHost>[]
}

function hostRowId(host: BaseHost) {
  return host.id ?? host.remark ?? 'host'
}

function isSelectableHost(host: BaseHost) {
  return typeof host.id === 'number'
}

function HostGridSkeleton() {
  return (
    <Card className="group relative h-full p-4">
      <div className="flex items-start gap-3">
        <Skeleton className="h-5 w-5 shrink-0 rounded-sm" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
            <Skeleton className="h-5 w-28 sm:w-36" />
          </div>
          <div className="mt-1.5 flex items-center gap-1">
            <Skeleton className="h-4 w-4 shrink-0" />
            <Skeleton className="h-4 w-40 sm:w-52" />
          </div>
          <div className="mt-1 flex items-center gap-1">
            <Skeleton className="h-4 w-4 shrink-0" />
            <Skeleton className="h-4 w-28 sm:w-36" />
          </div>
        </div>
        <Skeleton className="h-8 w-8 shrink-0" />
      </div>
    </Card>
  )
}

function HostGridRows(props: HostRowsProps) {
  const { filteredHosts, isCurrentlyLoading, canUpdate, selectedHostIds, handleSelectionChange,
    handleEdit, handleDuplicate, refresh, isSortingDisabled, canCreate } = props
  return (
    <ListGeneratorGrid
      data={filteredHosts}
      getRowId={hostRowId}
      isLoading={isCurrentlyLoading}
      loadingRows={6}
      className="max-w-screen-[2000px] min-h-screen gap-4 overflow-hidden"
      enableSelection={canUpdate}
      injectSelectionProps={canUpdate}
      selectedRowIds={selectedHostIds}
      onSelectionChange={handleSelectionChange}
      isRowSelectable={isSelectableHost}
      showEmptyState={false}
      renderItem={host => (
        <SortableHost
          key={host.id ?? 'new'}
          host={host}
          onEdit={handleEdit}
          onDuplicate={handleDuplicate}
          onDataChanged={refresh}
          disabled={isSortingDisabled}
          canUpdate={canUpdate}
          canCreate={canCreate}
        />
      )}
      renderSkeleton={index => <HostGridSkeleton key={index} />}
    />
  )
}

function HostListRows({ filteredHosts, columns, isCurrentlyLoading, canUpdate, selectedHostIds, handleSelectionChange, handleEdit, isSortingDisabled }: HostRowsProps) {
  return (
    <ListGenerator
      data={filteredHosts}
      columns={columns}
      getRowId={hostRowId}
      isLoading={isCurrentlyLoading}
      loadingRows={6}
      className="max-w-screen-[2000px] min-h-screen gap-3 overflow-hidden"
      enableSelection={canUpdate}
      selectedRowIds={selectedHostIds}
      onSelectionChange={handleSelectionChange}
      isRowSelectable={isSelectableHost}
      showEmptyState={false}
      onRowClick={canUpdate ? handleEdit : undefined}
      enableSorting={canUpdate}
      sortingDisabled={isSortingDisabled}
    />
  )
}

type HostsDisplayProps = HostRowsProps & {
  viewMode: 'grid' | 'list'
  sortableHosts: { id: UniqueIdentifier }[]
  handleDragEnd: (event: DragEndEvent) => Promise<void>
}

export function HostsDisplay({ viewMode, sortableHosts, handleDragEnd, ...props }: HostsDisplayProps) {
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  if (!props.isCurrentlyLoading && props.filteredHosts.length === 0) return null
  return (
    <DndContext key={viewMode} sensors={props.isSortingDisabled ? [] : sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={sortableHosts} strategy={rectSortingStrategy}>
        {viewMode === 'grid' ? <HostGridRows {...props} /> : <HostListRows {...props} />}
      </SortableContext>
    </DndContext>
  )
}

type Translate = ReturnType<typeof useTranslation>['t']

export function HostsEmptyNotice({ isEmpty, isSearchEmpty, t }: { isEmpty: boolean; isSearchEmpty: boolean; t: Translate }) {
  if (!isEmpty && !isSearchEmpty) return null
  return (
    <Card className="mb-12">
      <CardContent className="p-8 text-center">
        <div className="space-y-4">
          <h3 className="text-lg font-semibold">{isEmpty ? t('host.noHosts') : t('noResults')}</h3>
          <p className="text-muted-foreground mx-auto max-w-2xl">{isEmpty ? t('host.noHostsDescription') : t('host.noSearchResults')}</p>
        </div>
      </CardContent>
    </Card>
  )
}
