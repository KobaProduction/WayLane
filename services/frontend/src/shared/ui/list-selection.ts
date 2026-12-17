import { useMemo, type SyntheticEvent } from 'react'

export type RowId = string | number

type SelectionOptions<T> = {
  data: T[]
  getRowId: (item: T) => RowId
  enableSelection: boolean
  selectedRowIds: RowId[]
  onSelectionChange?: (ids: RowId[]) => void
  isRowSelectable?: (item: T) => boolean
}

export const headerSelectionCheckboxClassName = 'h-3.5 w-3.5 rounded-[3px] border-muted-foreground/40 data-[state=checked]:border-primary'
export const selectionCheckboxClassName =
  'h-3.5 w-3.5 rounded-[3px] border-muted-foreground/40 bg-background data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground'

export function stopSelectionClick(event: SyntheticEvent) {
  event.stopPropagation()
}

export function stopSelectionPointer(event: SyntheticEvent) {
  event.preventDefault()
  event.stopPropagation()
}

function useVisibleSelection<T>(options: SelectionOptions<T>) {
  const { data, enableSelection, getRowId, isRowSelectable } = options
  return useMemo(
    () => enableSelection ? data.filter(item => (isRowSelectable ? isRowSelectable(item) : true)).map(item => getRowId(item)) : [],
    [data, enableSelection, getRowId, isRowSelectable],
  )
}

function selectedAfterToggle(selectedRowIds: RowId[], selectedRowSet: Set<RowId>, rowId: RowId): RowId[] {
  return selectedRowSet.has(rowId)
    ? selectedRowIds.filter(selectedId => selectedId !== rowId)
    : [...selectedRowIds, rowId]
}

function selectedAfterVisibleToggle(checked: boolean, selectedRowIds: RowId[], selectedRowSet: Set<RowId>, visibleIds: RowId[]): RowId[] {
  if (!checked) {
    const visibleIdSet = new Set(visibleIds)
    return selectedRowIds.filter(selectedId => !visibleIdSet.has(selectedId))
  }

  return [...selectedRowIds, ...visibleIds.filter(rowId => !selectedRowSet.has(rowId))]
}

export function useListSelection<T>(options: SelectionOptions<T>) {
  const { enableSelection, selectedRowIds, onSelectionChange, isRowSelectable } = options
  const selectedRowSet = useMemo(() => new Set(selectedRowIds), [selectedRowIds])
  const visibleSelectableRowIds = useVisibleSelection(options)
  const isAllVisibleSelected = visibleSelectableRowIds.length > 0 && visibleSelectableRowIds.every(id => selectedRowSet.has(id))
  const isSomeVisibleSelected = !isAllVisibleSelected && visibleSelectableRowIds.some(id => selectedRowSet.has(id))

  const handleToggleRowSelection = (rowId: RowId, item: T) => {
    if (!enableSelection || !onSelectionChange || (isRowSelectable && !isRowSelectable(item))) return
    onSelectionChange(selectedAfterToggle(selectedRowIds, selectedRowSet, rowId))
  }

  const handleToggleAllVisibleSelection = (checked: boolean) => {
    if (!enableSelection || !onSelectionChange) return
    onSelectionChange(selectedAfterVisibleToggle(checked, selectedRowIds, selectedRowSet, visibleSelectableRowIds))
  }

  return { selectedRowSet, visibleSelectableRowIds, isAllVisibleSelected, isSomeVisibleSelected, handleToggleRowSelection, handleToggleAllVisibleSelection }
}
