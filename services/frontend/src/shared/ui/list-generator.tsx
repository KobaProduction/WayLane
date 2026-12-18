import React, { useMemo, useState } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronDown, GripVertical } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Skeleton } from './skeleton'
import { Checkbox } from './checkbox'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useTranslation } from 'react-i18next'
import { headerSelectionCheckboxClassName, selectionCheckboxClassName, stopSelectionClick, stopSelectionPointer, useListSelection, type RowId } from './list-selection'

export type ListColumnAlign = 'start' | 'center' | 'end'

export interface ListColumn<T> {
  id: string
  header: React.ReactNode
  cell: (item: T) => React.ReactNode
  width?: string
  mobileWidth?: string
  className?: string
  headerClassName?: string
  skeletonClassName?: string
  align?: ListColumnAlign
  hideOnMobile?: boolean
  hideInMobileDetails?: boolean
}

interface ListGeneratorProps<T> {
  data: T[]
  columns: ListColumn<T>[]
  getRowId: (item: T) => string | number
  isLoading?: boolean
  loadingRows?: number
  emptyState?: React.ReactNode
  showEmptyState?: boolean
  className?: string
  headerClassName?: string
  rowClassName?: string | ((item: T, index: number) => string)
  hideHeader?: boolean
  onRowClick?: (item: T) => void
  enableSorting?: boolean
  /** When true with {@link enableSorting}, rows snap to new positions with no reorder transition animation. */
  instantSortReorder?: boolean
  sortingDisabled?: boolean
  enableSelection?: boolean
  selectedRowIds?: Array<string | number>
  onSelectionChange?: (ids: Array<string | number>) => void
  isRowSelectable?: (item: T) => boolean
}

interface SortableListRowProps {
  rowId: string | number
  sortingDisabled: boolean
  instantSortReorder?: boolean
  renderRow: (props: { attributes: ReturnType<typeof useSortable>['attributes']; listeners: ReturnType<typeof useSortable>['listeners']; style: React.CSSProperties }) => React.ReactNode
}

function SortableListRow({ rowId, sortingDisabled, instantSortReorder = false, renderRow }: SortableListRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: rowId,
    disabled: sortingDisabled,
    ...(instantSortReorder ? { animateLayoutChanges: () => false, transition: null } : {}),
  })

  const style = {
    transform: CSS.Transform.toString(transform),
    ...(instantSortReorder ? {} : { transition }),
  }

  return <div ref={setNodeRef}>{renderRow({ attributes, listeners, style })}</div>
}

const getAlignClass = (align?: ListColumnAlign) => {
  switch (align) {
    case 'center':
      return 'justify-center'
    case 'end':
      return 'justify-end'
    default:
      return 'justify-start'
  }
}

const listTemplateClassName = 'grid items-center [grid-template-columns:var(--list-cols-mobile)] md:[grid-template-columns:var(--list-cols-desktop)]'

type Translate = ReturnType<typeof useTranslation>['t']

function useMobileColumns<T>(columns: ListColumn<T>[]) {
  const mobileDetails = useMemo(() => columns.filter(column => column.hideOnMobile), [columns])
  const mobileDetailDataColumns = useMemo(() => mobileDetails.filter(column => !!column.header && !column.hideInMobileDetails), [mobileDetails])
  const mobileDetailActionColumns = useMemo(() => mobileDetails.filter(column => !column.header), [mobileDetails])

  return {
    mobileDetailDataColumns,
    mobileDetailActionColumns,
    hasMobileExpandableDetails: mobileDetailDataColumns.length > 0,
    hasMobileTrailingWidth: mobileDetails.length > 0,
  }
}

function useMobileColumnWidths<T>(columns: ListColumn<T>[], trailing: boolean, actionCount: number) {
  return useMemo(() => {
    const visibleColumns = columns.filter(column => !column.hideOnMobile).map(column => column.mobileWidth ?? column.width ?? 'minmax(0, 1fr)')
    if (trailing) visibleColumns.push(actionCount > 0 ? 'max-content' : '32px')
    return visibleColumns.join(' ')
  }, [columns, trailing, actionCount])
}

function useListTemplateVars(desktop: string, mobile: string, enableSelection: boolean, enableSorting: boolean) {
  const desktopColumns = useMemo(
    () => [enableSorting ? '24px' : null, enableSelection ? '28px' : null, desktop].filter(Boolean).join(' '),
    [enableSelection, enableSorting, desktop],
  )
  const mobileColumns = useMemo(
    () => [enableSorting ? '24px' : null, enableSelection ? '28px' : null, mobile].filter(Boolean).join(' '),
    [enableSelection, enableSorting, mobile],
  )
  return useMemo(
    () => ({ '--list-cols-desktop': desktopColumns, '--list-cols-mobile': mobileColumns }) as React.CSSProperties,
    [desktopColumns, mobileColumns],
  )
}

function useListLayout<T>(columns: ListColumn<T>[], enableSelection: boolean, enableSorting: boolean) {
  const desktop = useMemo(() => columns.map(column => column.width ?? 'minmax(0, 1fr)').join(' '), [columns])
  const mobile = useMobileColumns(columns)
  const mobileWidths = useMobileColumnWidths(columns, mobile.hasMobileTrailingWidth, mobile.mobileDetailActionColumns.length)
  const listTemplateStyleVars = useListTemplateVars(desktop, mobileWidths, enableSelection, enableSorting)
  const dir = useDirDetection()
  return { ...mobile, listTemplateStyleVars, dir }
}

type ListLayout<T> = ReturnType<typeof useListLayout<T>>

type ListHeaderProps<T> = Pick<ListGeneratorProps<T>, 'columns' | 'headerClassName' | 'enableSorting' | 'enableSelection'> &
  Pick<ListLayout<T>, 'listTemplateStyleVars' | 'dir'> & {
    t: Translate
    checked: boolean | 'indeterminate'
    toggleAll: (checked: boolean) => void
  }

function ListHeader<T>(props: ListHeaderProps<T>) {
  const { columns, headerClassName, enableSorting, enableSelection, listTemplateStyleVars, dir, t, checked, toggleAll } = props
  return (
    <div className={cn(listTemplateClassName, 'text-muted-foreground gap-3 px-3 text-xs font-semibold uppercase', headerClassName)} style={listTemplateStyleVars}>
      {enableSorting && <div aria-hidden="true" />}
      {enableSelection && (
        <div className="flex items-center justify-center">
          <Checkbox
            aria-label={t('selectAll', { defaultValue: 'Select all' })}
            className={headerSelectionCheckboxClassName}
            checked={checked}
            onCheckedChange={value => toggleAll(!!value)}
            onClick={stopSelectionClick}
            onMouseDown={stopSelectionPointer}
            onPointerDown={stopSelectionPointer}
            onKeyDown={stopSelectionClick}
          />
        </div>
      )}
      {columns.map(column => (
        <div dir={dir} key={column.id} className={cn('min-w-0 truncate', getAlignClass(column.align), column.hideOnMobile && 'hidden md:block', column.headerClassName)}>
          {column.header}
        </div>
      ))}
    </div>
  )
}

type ListSkeletonRowProps<T> = Pick<ListGeneratorProps<T>, 'columns' | 'enableSorting' | 'enableSelection'> & {
  rowIndex: number
  listTemplateStyleVars: React.CSSProperties
}

function ListSkeletonRow<T>({ rowIndex, columns, enableSorting, enableSelection, listTemplateStyleVars }: ListSkeletonRowProps<T>) {
  return (
    <div className={cn(listTemplateClassName, 'bg-background gap-3 rounded-md border px-3 py-3')} style={listTemplateStyleVars}>
      {enableSorting && (
        <div className="flex items-center justify-center">
          <Skeleton className="size-5 shrink-0 rounded-md" aria-hidden />
        </div>
      )}
      {enableSelection && (
        <div className="flex items-center justify-center">
          <Skeleton className="h-3.5 w-3.5 shrink-0 rounded-[3px]" aria-hidden />
        </div>
      )}
      {columns.map(column => (
        <div key={`${column.id}-${rowIndex}`} className={cn('flex min-w-0 items-center', getAlignClass(column.align), column.hideOnMobile && 'hidden md:flex', column.className)}>
          <Skeleton className={cn('h-4 w-full', column.skeletonClassName)} />
        </div>
      ))}
    </div>
  )
}

type SortableRowBindings = Partial<Parameters<SortableListRowProps['renderRow']>[0]>
type ListRowContext<T> = ListLayout<T> &
  Pick<ListGeneratorProps<T>, 'columns' | 'rowClassName' | 'onRowClick' | 'enableSorting' | 'instantSortReorder' | 'enableSelection' | 'isRowSelectable'> & {
    sortingDisabled: boolean
    expandedRowId: RowId | null
    setExpandedRowId: React.Dispatch<React.SetStateAction<RowId | null>>
    selectedRowSet: Set<RowId>
    handleToggleRowSelection: (id: RowId, item: T) => void
    t: Translate
  }

type ListRowProps<T> = ListRowContext<T> & { rowId: RowId; item: T; index: number }
type ListRowContentProps<T> = ListRowProps<T> & { drag?: SortableRowBindings; isExpanded: boolean; canSelectRow: boolean; isSelected: boolean }

function ListRowMobileActions<T>(props: ListRowContentProps<T>) {
  const { hasMobileTrailingWidth, dir, mobileDetailActionColumns, rowId, item, hasMobileExpandableDetails, setExpandedRowId, isExpanded, t } = props
  if (!hasMobileTrailingWidth) return null
  return (
    <div className={cn('flex items-center justify-end gap-1 md:hidden', dir === 'rtl' && 'justify-start')}>
      {mobileDetailActionColumns.map(column => (
        <div key={`mobile-inline-actions-${column.id}-${rowId}`} className="text-sm">
          {column.cell(item)}
        </div>
      ))}
      {hasMobileExpandableDetails && (
        <button
          type="button"
          className="text-muted-foreground/80 hover:text-foreground inline-flex h-8 w-8 items-center justify-center rounded-full transition-all active:scale-95"
          onClick={event => {
            event.stopPropagation()
            setExpandedRowId(prev => (prev === rowId ? null : rowId))
          }}
          aria-label={t(isExpanded ? 'listControls.collapse' : 'listControls.expand')}
          aria-expanded={isExpanded}
        >
          <ChevronDown className={cn('h-4 w-4 transition-transform', isExpanded && 'rotate-180')} />
        </button>
      )}
    </div>
  )
}

function ListRowMobileDetails<T>(props: ListRowContentProps<T>) {
  const { hasMobileExpandableDetails, isExpanded, mobileDetailDataColumns, rowId, item, dir } = props
  if (!hasMobileExpandableDetails || !isExpanded) return null
  return (
    <div className="col-span-full mt-2 space-y-1.5 md:hidden">
      {mobileDetailDataColumns.length > 0 && (
        <div className="space-y-1">
          {mobileDetailDataColumns.map(column => {
            const cellContent = column.cell(item)
            if (cellContent === null || cellContent === undefined) return null

            return (
              <div key={`mobile-${column.id}-${rowId}`} dir={dir} className="flex items-start justify-between gap-3 px-1.5 py-1.5">
                <div className="text-muted-foreground shrink-0 text-start text-[10px] font-medium tracking-wide uppercase">{column.header}</div>
                <div className="min-w-0 text-end text-sm leading-5">{cellContent}</div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ListRowContent<T>(props: ListRowContentProps<T>) {
  const { drag, rowId, item, index, listTemplateStyleVars, rowClassName, onRowClick, isSelected, enableSorting, sortingDisabled,
    enableSelection, canSelectRow, t, handleToggleRowSelection, columns } = props
  const resolvedRowClassName = typeof rowClassName === 'function' ? rowClassName(item, index) : rowClassName
  return (
    <div
      className={cn(
        listTemplateClassName,
        'bg-background gap-3 overflow-hidden rounded-md border px-3 py-3',
        onRowClick && 'hover:bg-muted/40 cursor-pointer transition-colors',
        isSelected && 'border-primary/40 bg-muted/40',
        resolvedRowClassName,
      )}
      style={{ ...listTemplateStyleVars, ...drag?.style }}
      onClick={() => onRowClick?.(item)}
    >
      {enableSorting && (
        <button
          type="button"
          className={cn(
            'text-muted-foreground focus-visible:ring-ring focus-visible:ring-offset-background flex size-full max-h-9 touch-none items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-offset-2',
            sortingDisabled ? 'cursor-not-allowed opacity-40' : 'z-50 cursor-grab active:cursor-grabbing',
          )}
          onClick={event => event.stopPropagation()}
          disabled={sortingDisabled}
          {...(!sortingDisabled ? drag?.attributes : {})}
          {...(!sortingDisabled ? drag?.listeners : {})}
          aria-label={t('listControls.reorder')}
        >
          <GripVertical className="size-5 shrink-0" />
        </button>
      )}
      {enableSelection && (
        <div className="flex items-center justify-center" onClick={stopSelectionClick} onMouseDown={stopSelectionPointer} onPointerDown={stopSelectionPointer} onKeyDown={stopSelectionClick}>
          {canSelectRow ? (
            <Checkbox
              aria-label={t('select', { defaultValue: 'Select' })}
              className={selectionCheckboxClassName}
              checked={isSelected}
              onCheckedChange={() => handleToggleRowSelection(rowId, item)}
            />
          ) : (
            <div className="h-3.5 w-3.5" />
          )}
        </div>
      )}
      {columns.map(column => (
        <div
          key={`${column.id}-${rowId}`}
          className={cn('flex min-w-0 items-center overflow-x-hidden', getAlignClass(column.align), column.hideOnMobile && 'hidden md:flex', column.className)}
        >
          {column.cell(item)}
        </div>
      ))}
      <ListRowMobileActions {...props} />
      <ListRowMobileDetails {...props} />
    </div>
  )
}

function ListDataRow<T>(props: ListRowProps<T>) {
  const { rowId, item, hasMobileExpandableDetails, expandedRowId, enableSelection, isRowSelectable,
    selectedRowSet, enableSorting, sortingDisabled, instantSortReorder } = props
  const isExpanded = hasMobileExpandableDetails && expandedRowId === rowId
  const canSelectRow = Boolean(enableSelection && (isRowSelectable ? isRowSelectable(item) : true))
  const isSelected = selectedRowSet.has(rowId)
  const content = { ...props, isExpanded, canSelectRow, isSelected }

  if (!enableSorting) return <ListRowContent {...content} />
  return (
    <SortableListRow
      rowId={rowId}
      sortingDisabled={sortingDisabled}
      instantSortReorder={instantSortReorder}
      renderRow={drag => <ListRowContent {...content} drag={drag} />}
    />
  )
}

export function ListGenerator<T>({
  data,
  columns,
  getRowId,
  isLoading = false,
  loadingRows = 6,
  emptyState,
  showEmptyState = true,
  className,
  headerClassName,
  rowClassName,
  hideHeader = false,
  onRowClick,
  enableSorting = false,
  instantSortReorder = false,
  sortingDisabled = false,
  enableSelection = false,
  selectedRowIds = [],
  onSelectionChange,
  isRowSelectable,
}: ListGeneratorProps<T>) {
  const { t } = useTranslation()
  const [expandedRowId, setExpandedRowId] = useState<RowId | null>(null)
  const selection = useListSelection({ data, getRowId, enableSelection, selectedRowIds, onSelectionChange, isRowSelectable })
  const { selectedRowSet, isAllVisibleSelected, isSomeVisibleSelected, handleToggleRowSelection, handleToggleAllVisibleSelection } = selection
  const layout = useListLayout(columns, enableSelection, enableSorting)
  const { listTemplateStyleVars, dir } = layout
  const shouldShowEmptyState = showEmptyState && !isLoading && data.length === 0
  const showRows = !isLoading && data.length > 0
  const rowContext = {
    ...layout,
    columns, rowClassName, onRowClick, enableSorting, instantSortReorder, sortingDisabled,
    enableSelection, isRowSelectable, expandedRowId, setExpandedRowId, selectedRowSet,
    handleToggleRowSelection, t,
  }

  return (
    <div className={cn('flex w-full flex-col gap-2', className)}>
      {!hideHeader && (
        <ListHeader
          {...{ columns, headerClassName, enableSorting, enableSelection, listTemplateStyleVars, dir, t }}
          checked={isAllVisibleSelected || (isSomeVisibleSelected && 'indeterminate')}
          toggleAll={handleToggleAllVisibleSelection}
        />
      )}
      {isLoading && Array.from({ length: loadingRows }).map((_, rowIndex) => (
        <ListSkeletonRow key={'list-skeleton-' + rowIndex} {...{ rowIndex, columns, enableSorting, enableSelection, listTemplateStyleVars }} />
      ))}
      {showRows && data.map((item, index) => {
        const rowId = getRowId(item)
        return <ListDataRow key={rowId} {...rowContext} {...{ rowId, item, index }} />
      })}
      {shouldShowEmptyState && (emptyState ?? <div className="bg-background text-muted-foreground rounded-md border px-3 py-6 text-center text-sm">No results.</div>)}
    </div>
  )
}
