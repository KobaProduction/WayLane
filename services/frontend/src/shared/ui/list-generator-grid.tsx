import React from 'react'
import { useTranslation } from 'react-i18next'
import { Checkbox } from './checkbox'
import { Skeleton } from './skeleton'
import { cn } from '@/shared/lib/utils'

export interface ListGeneratorGridProps<T> {
  data: T[]
  getRowId: (item: T) => string | number
  isLoading?: boolean
  loadingRows?: number
  emptyState?: React.ReactNode
  showEmptyState?: boolean
  className?: string
  gridClassName?: string
  gridStyle?: React.CSSProperties
  renderItem: (item: T, index: number) => React.ReactNode
  renderSkeleton?: (index: number) => React.ReactNode
  enableSelection?: boolean
  /** When true, selection checkboxes are shown and `selected` / `selectionControl` may be injected into valid React element roots. */
  injectSelectionProps?: boolean
  selectedRowIds?: Array<string | number>
  onSelectionChange?: (ids: Array<string | number>) => void
  isRowSelectable?: (item: T) => boolean
}

import { headerSelectionCheckboxClassName, selectionCheckboxClassName, stopSelectionClick, stopSelectionPointer, useListSelection, type RowId } from './list-selection'

type Translate = ReturnType<typeof useTranslation>['t']
type SelectionToolbarProps = {
  checked: boolean | 'indeterminate'
  selectedVisibleRowCount: number
  totalVisibleRows: number
  t: Translate
  toggleAll: (checked: boolean) => void
}

function GridSelectionToolbar({ checked, selectedVisibleRowCount, totalVisibleRows, t, toggleAll }: SelectionToolbarProps) {
  const handleGridSelectionToolbarClick = () => toggleAll(checked !== true)
  const handleGridSelectionToolbarKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    handleGridSelectionToolbarClick()
  }

  return (
    <div
      role="button"
      tabIndex={0}
      className="bg-background hover:bg-muted/40 focus-visible:ring-ring flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
      onClick={handleGridSelectionToolbarClick}
      onKeyDown={handleGridSelectionToolbarKeyDown}
    >
      <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
        <Checkbox
          aria-label={t('selectAll', { defaultValue: 'Select all' })}
          className={headerSelectionCheckboxClassName}
          checked={checked}
          onCheckedChange={value => toggleAll(!!value)}
          onClick={stopSelectionClick}
          onPointerDown={stopSelectionClick}
          onKeyDown={stopSelectionClick}
        />
        <span className="truncate">{t('selectAll', { defaultValue: 'Select all' })}</span>
      </div>
      <span className="text-muted-foreground shrink-0 text-xs">
        {selectedVisibleRowCount}/{totalVisibleRows}
      </span>
    </div>
  )
}

type GridCardProps<T> = Pick<ListGeneratorGridProps<T>, 'enableSelection' | 'injectSelectionProps' | 'renderItem' | 'isRowSelectable'> & {
  item: T
  index: number
  rowId: RowId
  selectedRowSet: Set<RowId>
  t: Translate
  handleToggleRowSelection: (id: RowId, item: T) => void
}

function GridCardSelection({ selected, label, onToggle }: { selected: boolean; label: string; onToggle: () => void }) {
  return (
    <div className="flex shrink-0 items-center" onClick={stopSelectionClick} onMouseDown={stopSelectionPointer} onPointerDown={stopSelectionPointer} onKeyDown={stopSelectionClick}>
      <Checkbox aria-label={label} className={selectionCheckboxClassName} checked={selected} onCheckedChange={onToggle} />
    </div>
  )
}

function GridCard<T>(props: GridCardProps<T>) {
  const { item, index, rowId, enableSelection, injectSelectionProps, isRowSelectable, renderItem, selectedRowSet, t, handleToggleRowSelection } = props
  const canSelectRow = enableSelection && injectSelectionProps && (isRowSelectable ? isRowSelectable(item) : true)
  const isSelected = selectedRowSet.has(rowId)
  const gridItem = renderItem(item, index)
  const selectionLabel = t(isSelected ? 'selected' : 'select', {
    defaultValue: isSelected ? 'Selected' : 'Select',
  })

  const selectionControl = canSelectRow
    ? <GridCardSelection selected={isSelected} label={selectionLabel} onToggle={() => handleToggleRowSelection(rowId, item)} />
    : undefined
  const renderedGridItem =
    injectSelectionProps && React.isValidElement(gridItem)
      ? React.cloneElement(gridItem as React.ReactElement<{ selected?: boolean; selectionControl?: React.ReactNode }>, {
          selected: isSelected,
          selectionControl,
        })
      : gridItem

  return <div className="relative">{renderedGridItem}</div>
}

export function ListGeneratorGrid<T>({
  data,
  getRowId,
  isLoading = false,
  loadingRows = 6,
  emptyState,
  showEmptyState = true,
  className,
  gridClassName,
  gridStyle,
  renderItem,
  renderSkeleton,
  enableSelection = false,
  injectSelectionProps = false,
  selectedRowIds = [],
  onSelectionChange,
  isRowSelectable,
}: ListGeneratorGridProps<T>) {
  const { t } = useTranslation()
  const selection = useListSelection({ data, getRowId, enableSelection, selectedRowIds, onSelectionChange, isRowSelectable })
  const { selectedRowSet, visibleSelectableRowIds, isAllVisibleSelected, isSomeVisibleSelected, handleToggleRowSelection, handleToggleAllVisibleSelection } = selection
  const shouldShowEmptyState = showEmptyState && !isLoading && data.length === 0
  const showRows = !isLoading && data.length > 0
  const selectedVisibleRowCount = visibleSelectableRowIds.filter(id => selectedRowSet.has(id)).length
  const cardOptions = { enableSelection, injectSelectionProps, isRowSelectable, renderItem, selectedRowSet, t, handleToggleRowSelection }

  return (
    <div className={cn('flex w-full flex-col gap-2', className)}>
      {enableSelection && injectSelectionProps && visibleSelectableRowIds.length > 0 && (
        <GridSelectionToolbar
          checked={isAllVisibleSelected || (isSomeVisibleSelected && 'indeterminate')}
          selectedVisibleRowCount={selectedVisibleRowCount}
          totalVisibleRows={visibleSelectableRowIds.length}
          t={t}
          toggleAll={handleToggleAllVisibleSelection}
        />
      )}
      <div className={cn('grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3', gridClassName)} style={gridStyle}>
        {isLoading &&
          Array.from({ length: loadingRows }).map((_, index) =>
            renderSkeleton ? (
              <div key={`grid-skeleton-${index}`}>{renderSkeleton(index)}</div>
            ) : (
              <div key={`grid-skeleton-${index}`} className="bg-background rounded-md border p-4">
                <div className="space-y-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-4/5" />
                </div>
              </div>
            ),
          )}
        {showRows && data.map((item, index) => {
          const rowId = getRowId(item)
          return <GridCard key={rowId} item={item} index={index} rowId={rowId} {...cardOptions} />
        })}
      </div>
      {shouldShowEmptyState && (emptyState ?? <div className="bg-background text-muted-foreground rounded-md border px-3 py-6 text-center text-sm">No results.</div>)}
    </div>
  )
}
