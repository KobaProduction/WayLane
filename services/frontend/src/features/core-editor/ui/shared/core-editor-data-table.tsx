import ViewToggle from '@/shared/ui/view-toggle'
import { ListGenerator, type ListColumn } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { Card } from '@/shared/ui/card'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Skeleton } from '@/shared/ui/skeleton'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { CORE_EDITOR_VIEW_MODE_STORAGE_KEY, DEFAULT_CORE_EDITOR_VIEW_MODE } from '@/shared/lib/dashboardPreferenceStorage'
import { closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, type UniqueIdentifier, useSensor, useSensors } from '@dnd-kit/core'
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import type { Column, ColumnDef, HeaderGroup, Table } from '@tanstack/react-table'
import { flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { cn } from '@/shared/lib/utils'
import { CoreEditorListItemCard } from './core-editor-list-item-card'
import { CoreEditorSortableGridCard } from './core-editor-sortable-grid-card'
import { CoreEditorRowActionsMenu, type CoreEditorRowAction } from './core-editor-row-actions-menu'
import { Search, X } from 'lucide-react'
import { usePersistValidationItems } from './persist-validation-context'
import { filterValidationListBlockingErrors, filterValidationListItemsByPathPrefix } from './validation-summary'
import { validationRowPrefix } from '../../lib/validation-location'
import { useContext, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { SectionActions } from '../shell/section-actions'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { ReactNode } from 'react'

function stripActionsColumns<T>(columns: ColumnDef<T, unknown>[]) {
  return columns.filter(col => !(typeof col.id === 'string' && col.id === 'actions'))
}

function defaultSearchHaystack<TData>(item: TData): string {
  try {
    return JSON.stringify(item)
  } catch {
    return String(item)
  }
}

/** Grid loading placeholder aligned with {@link CoreEditorListItemCard} / {@link CoreEditorSortableGridCard}. */
function CoreEditorGridCardSkeleton({ reorderEnabled, selectionEnabled }: { reorderEnabled: boolean; selectionEnabled: boolean }) {
  return (
    <Card className={cn('relative h-full max-w-full min-w-0 overflow-hidden px-4 py-5', 'group cursor-default')}>
      <div className="flex max-w-full min-w-0 items-start gap-3">
        {reorderEnabled ? <Skeleton className="mt-0.5 h-11 w-10 shrink-0 rounded-md sm:mt-1 sm:h-6 sm:w-6" aria-hidden /> : null}
        {selectionEnabled ? (
          <div className="pt-1">
            <Skeleton className="h-3.5 w-3.5 shrink-0 rounded-[3px]" aria-hidden />
          </div>
        ) : null}
        <div className="flex max-w-full min-w-0 flex-1 items-start gap-3 overflow-hidden">
          <div className="min-w-0 flex-1 overflow-hidden">
            <div className="flex min-w-0 items-center gap-2">
              <Skeleton className="h-5 w-[min(100%,14rem)]" />
            </div>
            <div className="mt-2 space-y-0.5">
              <Skeleton className="h-3.5 w-10 sm:w-12" />
              <Skeleton className="h-[13px] w-full max-w-48" />
              <Skeleton className="h-[13px] w-full max-w-40" />
              <Skeleton className="hidden h-[13px] w-full max-w-36 sm:block" />
            </div>
          </div>
          <div className="flex shrink-0">
            <Skeleton className="size-8 rounded-md" aria-hidden />
          </div>
        </div>
      </div>
    </Card>
  )
}

export interface CoreEditorDataTableProps<TData> {
  columns: ColumnDef<TData, unknown>[]
  data: TData[]
  validationCollection?: Parameters<typeof validationRowPrefix>[0]
  getRowId?: (row: TData, index: number) => string
  onRowClick?: (row: TData, rowIndex: number) => void
  /** Disable editing individual rows when the current native API has no safe mutation contract. */
  canEditRow?: (row: TData) => boolean
  /** Remove single row index (menus + dialogs stay in sections). */
  onRemoveRow?: (index: number) => void
  /** Indices of rows to remove after bulk confirmation (typically many at once). */
  onBulkRemove?: (indices: number[]) => void
  /** Explain references which must be unlinked before a native row may be removed. */
  removalBlockers?: (index: number, selected: ReadonlySet<number>) => string[]
  /** When set, row remove and bulk remove cannot drop the list below this count. */
  minRowCount?: number
  /** Toast (and guard) when remove would violate {@link minRowCount}. */
  minRowCountMessage?: string
  enableSelection?: boolean
  canSelectRow?: (row: TData) => boolean
  bulkDeleteTitle?: string
  bulkDeleteDescription?: string
  emptyLabel?: string
  /** Drag-and-drop reorder (same primitives as hosts + subscription apps). Pair with {@link onReorder}. */
  enableReorder?: boolean
  onReorder?: (fromIndex: number, toIndex: number) => void
  /** When true, drag handles remain visible but reorder is disabled (`sensors=[]`). */
  sortingDisabled?: boolean
  /** Values matched against the search query (substring, case-insensitive). Defaults to JSON.stringify(row). */
  getSearchableText?: (item: TData) => string
  searchPlaceholder?: string
  /** Optional controls rendered next to the grid/list view toggle. */
  toolbarActions?: ReactNode
  getRowActions?: (row: TData, index: number) => CoreEditorRowAction[]
}

interface EditorTableProjection<TData> {
  table: Table<TData>
  displayData: TData[]
  originalIndices: number[]
  resolveKey: (item: TData, index: number) => string
  hasSearch: boolean
}

function visibleTableEntries<TData>(data: TData[], search: string, searchText?: (item: TData) => string) {
  const entries = data.map((item, originalIndex) => ({ item, originalIndex }))
  const haystack = searchText ?? defaultSearchHaystack
  return search ? entries.filter(({ item }) => haystack(item).toLowerCase().includes(search)) : entries
}

function useEditorTableProjection<TData>(props: CoreEditorDataTableProps<TData>, searchQuery: string): EditorTableProjection<TData> {
  const { data, getSearchableText, getRowId, columns } = props
  const search = searchQuery.trim().toLowerCase()
  const entries = useMemo(() => visibleTableEntries(data, search, getSearchableText), [data, search, getSearchableText])
  const displayData = useMemo(() => entries.map(entry => entry.item), [entries])
  const originalIndices = useMemo(() => entries.map(entry => entry.originalIndex), [entries])
  const resolveKey = useMemo(() => getRowId ?? ((_item: TData, index: number) => String(index)), [getRowId])
  const dataColumns = useMemo(() => stripActionsColumns(columns), [columns])
  const table = useReactTable({
    data: displayData, columns: dataColumns,
    getRowId: (item, index) => resolveKey(item, originalIndices[index]), getCoreRowModel: getCoreRowModel(),
  })
  return { table, displayData, originalIndices, resolveKey, hasSearch: !!search }
}

function handleEditorReorder<TData>(
  event: DragEndEvent, props: CoreEditorDataTableProps<TData>,
  projection: EditorTableProjection<TData>, ids: UniqueIdentifier[], disabled: boolean,
) {
  const { active, over } = event
  if (disabled || !props.enableReorder || !props.onReorder || !over || active.id === over.id) return
  const from = ids.indexOf(active.id)
  const to = ids.indexOf(over.id)
  if (from >= 0 && to >= 0) props.onReorder(projection.originalIndices[from], projection.originalIndices[to])
}

function EditorTableOrder<TData>({ props, projection, children }: {
  props: CoreEditorDataTableProps<TData>; projection: EditorTableProjection<TData>; children: ReactNode
}) {
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  if (!props.enableReorder || !props.onReorder) return <>{children}</>
  const ids = projection.displayData.map((item, index) => projection.resolveKey(item, projection.originalIndices[index]))
  const disabled = props.sortingDisabled || projection.hasSearch
  return <DndContext sensors={disabled ? [] : sensors} collisionDetection={closestCenter}
    onDragEnd={event => handleEditorReorder(event, props, projection, ids, !!disabled)} autoScroll={false}>
    <SortableContext items={ids} strategy={rectSortingStrategy}>{children}</SortableContext>
  </DndContext>
}

interface ColumnProjection<TData> {
  table: EditorTableProjection<TData>
  firstSummary?: string
  collection?: CoreEditorDataTableProps<TData>['validationCollection']
  validation: ReturnType<typeof usePersistValidationItems>
  t: ReturnType<typeof useTranslation>['t']
}

function renderTableCell<TData>(item: TData, id: string, model: ColumnProjection<TData>) {
  const { table, firstSummary, collection, validation, t } = model
  const displayIndex = table.displayData.indexOf(item)
  if (displayIndex < 0) return null
  const cell = table.table.getRowModel().rows[displayIndex]?.getVisibleCells().find(candidate => candidate.column.id === id)
  if (!cell) return null
  const content = flexRender(cell.column.columnDef.cell, cell.getContext())
  if (!collection || id !== firstSummary) return content
  const prefix = validationRowPrefix(collection, table.originalIndices[displayIndex])
  const count = filterValidationListBlockingErrors(filterValidationListItemsByPathPrefix(validation, prefix)).length
  if (!count) return content
  return <div className="min-w-0 space-y-0.5">
    <div className="min-w-0">{content}</div>
    <span className="block text-xs font-medium text-destructive">{t('coreEditor.diagnostics.errorCount', { count })}</span>
  </div>
}

function listColumnFor<TData>(column: Column<TData, unknown>, headerGroup: HeaderGroup<TData>, model: ColumnProjection<TData>): ListColumn<TData> {
  const header = headerGroup.headers.find(item => item.column.id === column.id && !item.isPlaceholder)
  const index = column.id === 'index'
  return {
    id: column.id, width: index ? 'max-content' : undefined, align: 'start',
    headerClassName: cn('truncate', index && 'pe-1 md:pe-3'), className: cn('text-sm py-0.5', index && 'pe-1 md:pe-3'),
    skeletonClassName: index ? 'h-4 w-6 shrink-0' : column.id === 'port' ? 'h-4 max-w-[4rem]' : undefined,
    hideOnMobile: !index && column.id !== model.firstSummary,
    header: header ? flexRender(column.columnDef.header, header.getContext()) : null,
    cell: item => renderTableCell(item, column.id, model),
  }
}

function projectListColumns<TData>(table: EditorTableProjection<TData>, collection: CoreEditorDataTableProps<TData>['validationCollection'],
  validation: ReturnType<typeof usePersistValidationItems>, t: ReturnType<typeof useTranslation>['t'],
) {
  const headers = table.table.getHeaderGroups()[0]
  if (!headers) return []
  const columns = table.table.getVisibleLeafColumns()
  const firstSummary = columns.find(column => column.id !== 'index')?.id
  return columns.map(column => listColumnFor(column, headers, { table, collection, validation, t, firstSummary }))
}

function EditorRowActions<TData>({ item, index, options }: {
  item: TData; index: number; options: CoreEditorDataTableProps<TData>
}) {
  const { onRowClick, canEditRow, onRemoveRow, getRowActions, minRowCount, data } = options
  const canEdit = onRowClick && (!canEditRow || canEditRow(item))
  return <CoreEditorRowActionsMenu
    onEdit={canEdit ? () => onRowClick(item, index) : undefined}
    onRemove={onRemoveRow ? () => onRemoveRow(index) : undefined}
    extraActions={getRowActions?.(item, index)}
    removeDisabled={minRowCount != null && data.length <= minRowCount}
  />
}

function menuColumn<TData>(props: CoreEditorDataTableProps<TData>, table: EditorTableProjection<TData>): ListColumn<TData> {
  return {
    id: '__menu', header: '', width: '44px', align: 'end', hideOnMobile: true, skeletonClassName: 'size-8 max-w-8 shrink-0 rounded-md',
    cell: item => {
      const index = table.displayData.indexOf(item)
      return index < 0 ? null : <EditorRowActions item={item} index={table.originalIndices[index]} options={props} />
    },
  }
}

function useEditorListColumns<TData>(props: CoreEditorDataTableProps<TData>, projection: EditorTableProjection<TData>) {
  const { t, i18n } = useTranslation()
  const validation = usePersistValidationItems()
  const columns = useMemo(() => projectListColumns(projection, props.validationCollection, validation, t), [
    projection.table, projection.displayData, projection.originalIndices, props.validationCollection, validation, i18n.language, t,
  ])
  return { content: columns, list: [...columns, menuColumn(props, projection)] }
}

function activatedRow<TData>(props: CoreEditorDataTableProps<TData>, item: TData, originalIndex: number) {
  if (originalIndex >= 0) props.onRowClick?.(item, originalIndex)
}

function EditorGridCard<TData>({ item, displayIndex, columns, projection, props }: {
  item: TData; displayIndex: number; columns: ListColumn<TData>[]; projection: EditorTableProjection<TData>; props: CoreEditorDataTableProps<TData>
}) {
  const originalIndex = projection.originalIndices[displayIndex]
  const indexColumn = columns.find(column => column.id === 'index')
  const payload = columns.filter(column => column.id !== 'index')
  const primary = payload[0]?.cell(item)
  const title = <div className="min-w-0 font-medium">{primary ?? <span className="text-muted-foreground">—</span>}</div>
  const lines: ReactNode[] = []
  if (indexColumn) lines.push(
    <span dir="ltr" className="text-muted-foreground/90 text-[11px]">
      {indexColumn.header != null ? String(indexColumn.header) : '#'} {originalIndex + 1}
    </span>,
  )
  for (const column of payload.slice(1)) {
    const value = column.cell(item)
    if (value === null || value === undefined || value === false) continue
    lines.push(<div key={column.id} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
      {column.header != null && <span className="text-muted-foreground shrink-0 text-[11px] font-medium tracking-wide">{column.header}</span>}
      <span className="min-w-0">{value}</span>
    </div>)
  }
  const card = {
    title, lines, actionsMenu: <EditorRowActions item={item} index={originalIndex} options={props} />,
    onOpen: () => activatedRow(props, item, originalIndex),
  }
  if (props.enableReorder && props.onReorder) return <CoreEditorSortableGridCard {...card}
    sortableId={projection.resolveKey(item, originalIndex)} sortingDisabled={props.sortingDisabled || projection.hasSearch} />
  return <CoreEditorListItemCard {...card} />
}

function useEditorBulkSelection<TData>(props: CoreEditorDataTableProps<TData>, projection: EditorTableProjection<TData>, searchQuery: string) {
  const [picked, setPicked] = useState<(string | number)[]>([])
  const [open, setOpen] = useState(false)
  const enabled = !!props.onBulkRemove && props.enableSelection !== false
  useEffect(() => { setPicked([]) }, [searchQuery])
  const keys = new Set(picked.map(String))
  const indices = projection.originalIndices.filter(index => keys.has(projection.resolveKey(props.data[index], index)))
  const selected = new Set(indices)
  const dependencies = indices.flatMap(index => props.removalBlockers?.(index, selected) ?? [])
  return { picked, setPicked, open, setOpen, enabled, keys, indices, dependencies }
}

function EditorBulkRemove<TData>({ props, selection }: {
  props: CoreEditorDataTableProps<TData>; selection: ReturnType<typeof useEditorBulkSelection<TData>>
}) {
  const { t } = useTranslation()
  const { picked, setPicked, indices, keys, open, setOpen, enabled, dependencies } = selection
  const { minRowCount, onBulkRemove, minRowCountMessage } = props
  const allowed = !minRowCount || picked.length === 0 || picked.length <= props.data.length - minRowCount
  const clear = () => setPicked([])
  const confirm = () => {
    if (!enabled || dependencies.length) { setOpen(false); return }
    if (!indices.length || indices.length !== keys.size) { clear(); setOpen(false); return }
    if (minRowCount != null && props.data.length - indices.length < minRowCount) {
      toast.error(minRowCountMessage ?? t('coreEditor.minRowsBlocked', { defaultValue: 'That would remove too many entries.' }))
      setOpen(false)
      return
    }
    onBulkRemove?.(indices)
    clear()
    setOpen(false)
  }
  const title = dependencies.length ? t('coreEditor.blaze.unlinkFirst')
    : props.bulkDeleteTitle ?? t('coreEditor.bulkRemove.title', { defaultValue: 'Remove selected entries' })
  const description = picked.length ? props.bulkDeleteDescription ?? t('coreEditor.bulkRemove.description', {
    count: picked.length, defaultValue: 'Remove {{count}} selected items? They will be dropped from configuration.',
  }) : ''
  return <>
    {enabled && <BulkActionsBar selectedCount={picked.length} onClear={clear}
      onDelete={picked.length > 0 && allowed ? () => setOpen(true) : undefined} />}
    <BulkActionAlertDialog open={open} onOpenChange={setOpen} title={title}
      description={dependencies.length ? dependencies.join(' • ') : description}
      actionLabel={dependencies.length ? t('coreEditor.blaze.closePlan') : t('delete')}
      onConfirm={confirm} destructive={!dependencies.length} />
  </>
}

function EditorTableToolbar({ searchQuery, setSearchQuery, searchPlaceholder, toolbarActions, viewMode, setViewMode }: {
  searchQuery: string; setSearchQuery: (value: string) => void; searchPlaceholder?: string; toolbarActions?: ReactNode
  viewMode: ReturnType<typeof usePersistedViewMode>[0]; setViewMode: ReturnType<typeof usePersistedViewMode>[1]
}) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const actionSlot = useContext(SectionActions)
  const clearSearch = () => setSearchQuery('')
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className={cn('relative min-w-0 flex-1 sm:max-w-md', !actionSlot && toolbarActions && 'max-sm:basis-full')}>
        <Search className={cn('text-muted-foreground pointer-events-none absolute top-1/2 h-4 w-4 -translate-y-1/2', dir === 'rtl' ? 'right-2.5' : 'left-2.5')} aria-hidden />
        <Input
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder={searchPlaceholder ?? t('search')}
          className="h-9 px-9"
          aria-label={t('search')}
        />
        {searchQuery ? (
          <Button type="button" size="icon" variant="ghost" aria-label={t('clear')} onClick={clearSearch}
            className="absolute end-1 top-1/2 -translate-y-1/2 text-muted-foreground"><X aria-hidden="true" /></Button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 sm:justify-start">
        {actionSlot && toolbarActions ? createPortal(toolbarActions, actionSlot) : toolbarActions}
        <ViewToggle value={viewMode} onChange={setViewMode} />
      </div>
    </div>
  )
}

interface EditorTableViewsProps<TData> {
  props: CoreEditorDataTableProps<TData>
  projection: EditorTableProjection<TData>
  columns: ReturnType<typeof useEditorListColumns<TData>>
  selection: ReturnType<typeof useEditorBulkSelection<TData>>
  viewMode: ReturnType<typeof usePersistedViewMode>[0]
}

function EditorTableViews<TData>({ props, projection, columns, selection, viewMode }: EditorTableViewsProps<TData>) {
  const { t } = useTranslation()
  const { displayData, originalIndices, resolveKey, hasSearch } = projection
  const reorderEnabled = !!props.enableReorder && !!props.onReorder
  const emptyLabel = props.emptyLabel ?? t('noResults', { defaultValue: 'No results' })
  const empty = hasSearch && props.data.length > 0 ? t('noSearchResults', { defaultValue: 'No results match your search.' }) : emptyLabel
  const emptyState = <div className="text-muted-foreground rounded-md border px-4 py-10 text-center text-sm">{empty}</div>
  const common = {
    data: displayData, isRowSelectable: props.canSelectRow,
    getRowId: (item: TData) => {
      const index = displayData.indexOf(item)
      return index < 0 ? String(index) : resolveKey(item, originalIndices[index])
    },
    emptyState, showEmptyState: !displayData.length, enableSelection: selection.enabled,
    selectedRowIds: selection.enabled ? selection.picked : undefined,
    onSelectionChange: selection.enabled ? selection.setPicked : undefined,
  }
  if (viewMode === 'grid') return <ListGeneratorGrid<TData> {...common}
    className={cn('gap-4', reorderEnabled && 'max-w-full min-w-0 overflow-hidden')}
    injectSelectionProps={selection.enabled}
    renderItem={(item, index) => <EditorGridCard item={item} displayIndex={index} columns={columns.content} projection={projection} props={props} />}
    renderSkeleton={() => <CoreEditorGridCardSkeleton reorderEnabled={reorderEnabled} selectionEnabled={selection.enabled} />} />
  return <ListGenerator<TData> {...common} columns={columns.list}
    className={cn('gap-1.5', reorderEnabled && 'max-w-full min-w-0 overflow-hidden')}
    onRowClick={props.onRowClick ? item => {
      const index = displayData.indexOf(item)
      if (index >= 0) activatedRow(props, item, originalIndices[index])
    } : undefined}
    enableSorting={reorderEnabled} sortingDisabled={props.sortingDisabled || (reorderEnabled && hasSearch)} />
}

export function CoreEditorDataTable<TData>(props: CoreEditorDataTableProps<TData>) {
  const [viewMode, setViewMode] = usePersistedViewMode(CORE_EDITOR_VIEW_MODE_STORAGE_KEY, DEFAULT_CORE_EDITOR_VIEW_MODE)
  const [searchQuery, setSearchQuery] = useState('')
  const projection = useEditorTableProjection(props, searchQuery)
  const selection = useEditorBulkSelection(props, projection, searchQuery)
  const columns = useEditorListColumns(props, projection)
  return <div className="space-y-2">
    <EditorTableToolbar searchQuery={searchQuery} setSearchQuery={setSearchQuery} searchPlaceholder={props.searchPlaceholder}
      toolbarActions={props.toolbarActions} viewMode={viewMode} setViewMode={setViewMode} />
    <EditorBulkRemove props={props} selection={selection} />
    <EditorTableOrder props={props} projection={projection}>
      <EditorTableViews props={props} projection={projection} columns={columns} selection={selection} viewMode={viewMode} />
    </EditorTableOrder>
  </div>
}
