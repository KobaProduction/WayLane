import { ColumnDef, RowSelectionState, type Header, type Row, type Table as TableInstance, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { cn } from '@/shared/lib/utils'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useState, memo, useCallback, type MouseEvent } from 'react'
import { ChevronDown, Edit2, Power, PowerOff, RefreshCw, Trash2, UserRound, UserRoundKey, MoreVertical, Ticket } from 'lucide-react'
import { AdminSubscriptionPreviewMenuItem } from './admin-subscription-preview-menu-item'
import { Button } from '@/shared/ui/button'
import { getAdminStatus, type AdminDetails } from '@/entities/administrator'
import { useTranslation } from 'react-i18next'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Skeleton } from '@/shared/ui/skeleton'
import { isOwner, roleLabel } from '@/entities/administrator'
import { UsageSliderCompact } from '@/entities/subscription'
import { adminSubscriptionLimit } from './columns'

interface DataTableProps<TData extends AdminDetails> {
  columns: ColumnDef<TData, any>[]
  data: TData[]
  currentAdminUsername?: string
  canPreviewSubscriptions: (id: number | null | undefined) => boolean
  onEdit?: (admin: AdminDetails) => void
  onDelete?: (admin: AdminDetails) => void
  onToggleStatus?: (admin: AdminDetails) => void
  setStatusToggleDialogOpen: (isOpen: boolean) => void
  onResetUsage?: (admin: AdminDetails) => void
  onSelectionChange?: (selectedIds: number[]) => void
  selectedIds?: number[]
  enableSelection?: boolean
  isLoading?: boolean
  isFetching?: boolean
}

type ExpandedAdminProps = Pick<DataTableProps<AdminDetails>, 'onEdit' | 'onDelete' | 'onToggleStatus' | 'onResetUsage' | 'currentAdminUsername' | 'canPreviewSubscriptions'>

type AdminMenuProps = ExpandedAdminProps & { row: AdminDetails }

function mobileAdminMenuState({ row, onDelete, onToggleStatus, onResetUsage, currentAdminUsername, canPreviewSubscriptions }: AdminMenuProps) {
  const canAlterOther = !isOwner(row) && row.username !== currentAdminUsername
  const canToggle = canAlterOther && !!onToggleStatus
  const canDeleteAdmin = canAlterOther && !!onDelete
  const preview = row.id && canPreviewSubscriptions(row.id) ? row.id : null
  return { canToggle, canDeleteAdmin, preview, visible: Boolean(canToggle || onResetUsage || canDeleteAdmin || preview) }
}

function MobileAdminMenu(props: AdminMenuProps) {
  const { row, onDelete, onToggleStatus, onResetUsage } = props
  const { t } = useTranslation()
  const { canToggle, canDeleteAdmin, preview, visible } = mobileAdminMenuState(props)
  const isDisabled = getAdminStatus(row) === 'disabled'
  if (!visible) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={t('adminSubscriptionPreview.actions', { name: row.username })}>
          <MoreVertical className="!h-3.5 !w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <AdminSubscriptionPreviewMenuItem adminId={preview} />
        {canToggle && onToggleStatus && (
          <DropdownMenuItem
            onSelect={e => {
              e.preventDefault()
              e.stopPropagation()
              onToggleStatus(row)
            }}
          >
            {isDisabled ? <Power className="mr-2 h-4 w-4" /> : <PowerOff className="mr-2 h-4 w-4" />}
            {t(isDisabled ? 'adminSubscriptionPreview.accountsEnable' : 'adminSubscriptionPreview.accountsDisable')}
          </DropdownMenuItem>
        )}
        {onResetUsage && (
          <DropdownMenuItem
            onSelect={e => {
              e.preventDefault()
              e.stopPropagation()
              onResetUsage(row)
            }}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            {t('adminSubscriptionPreview.accountsReset')}
          </DropdownMenuItem>
        )}
        {canDeleteAdmin && (
          <>
            {(canToggle || onResetUsage || preview) && <DropdownMenuSeparator />}
            <DropdownMenuItem
              className="text-destructive"
              onSelect={e => {
                e.preventDefault()
                e.stopPropagation()
                onDelete?.(row)
              }}
            >
              <Trash2 className="mr-2 h-4 w-4" />
              {t('adminSubscriptionPreview.accountsDelete')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function AdminMobileSummary({ row }: { row: AdminDetails }) {
  const { t } = useTranslation()
  const maximum = adminSubscriptionLimit(row)
  const total = row.total_users || 0
  const Icon = isOwner(row) ? UserRoundKey : UserRound
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-xs">
      <div className="flex items-center gap-1.5 leading-none">
        <Ticket className="text-muted-foreground h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="text-muted-foreground">{t('admins.total.subscriptions')}:</span>
        <span dir="ltr" className="text-foreground" style={{ unicodeBidi: 'isolate' }}>
          {maximum != null ? `${total} / ${maximum}` : total}
        </span>
      </div>
      <div className="flex items-center gap-1.5 leading-none">
        <Icon className="text-muted-foreground h-3 w-3 shrink-0" />
        <span className="text-muted-foreground">{t('admins.role')}:</span>
        <span className="text-foreground">{roleLabel(row)}</span>
      </div>
    </div>
  )
}

const ExpandedRowContent = memo(function ExpandedRowContent(props: ExpandedAdminProps & { row: AdminDetails }) {
  const { t } = useTranslation()
  const { row, onEdit } = props
  return (
    <div className="flex flex-col gap-y-3 border-b px-3 py-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <AdminMobileSummary row={row} />
        <div className="flex justify-end gap-1">
          {onEdit && (
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" onClick={() => onEdit(row)} title={t('edit')}>
              <Edit2 className="!h-3.5 !w-3.5" />
            </Button>
          )}
          <MobileAdminMenu {...props} />
        </div>
      </div>
      <UsageSliderCompact isMobile status={getAdminStatus(row)} total={row.data_limit}
        totalUsedTraffic={row.lifetime_used_traffic ?? undefined} used={row.used_traffic || 0} />
    </div>
  )
})

const mobileColumns = new Set(['select', 'username', 'status', 'used_traffic', 'chevron'])
const commonCellWidths: Record<string, string> = {
  username: 'max-w-[calc(100vw-32px-70px-104px-40px-56px)] !px-0',
  status: '!px-2',
  select: 'w-8 !px-1 !py-5',
}

function adminCellClassName(id: string, isRTL: boolean, loading = false) {
  const desktopOnly = !mobileColumns.has(id)
  const traffic = id === 'used_traffic'
  return cn(
    'text-sm',
    traffic ? 'w-[104px] px-1 md:w-[290px] md:px-2 md:whitespace-nowrap' : 'whitespace-nowrap py-1.5',
    commonCellWidths[id],
    !loading && id === 'lifetime_used_traffic' && 'hidden md:table-cell md:w-auto md:px-2 md:text-left',
    id === 'chevron' && 'w-10 px-2',
    desktopOnly && 'hidden !p-0 md:table-cell',
    id === 'chevron' && 'table-cell md:hidden',
    desktopOnly && (isRTL ? 'pl-1.5 sm:pl-3' : 'pr-1.5 sm:pr-3'),
  )
}

const headerWidths: Record<string, string> = {
  select: 'w-8 !px-1 py-1.5', username: 'w-auto md:w-auto', total_users: '!px-0', status: '!px-2',
  used_traffic: 'w-[104px] px-1 md:w-[290px] md:px-2 md:text-left',
  lifetime_used_traffic: 'hidden md:table-cell md:w-auto md:px-2 md:text-left',
  chevron: 'table-cell w-10 px-2 md:hidden',
}

function AdminTableHeaderCell<TData extends AdminDetails>({ header, isRTL }: { header: Header<TData, unknown>; isRTL: boolean }) {
  const id = header.id
  return (
    <TableHead className={cn('bg-background sticky z-10 text-xs', isRTL && 'text-right', headerWidths[id], !mobileColumns.has(id) && 'hidden md:table-cell')}>
      {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
    </TableHead>
  )
}

function AdminTrafficSkeleton() {
  return (
    <div className="flex items-center justify-between gap-1 py-1">
      <Skeleton className="h-4 w-20 md:hidden" />
      <div className="hidden min-w-0 flex-1 space-y-2 md:block">
        <Skeleton className="h-1.5 w-full rounded-full" />
        <div className="flex justify-between gap-3">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>
    </div>
  )
}

function AdminCellSkeleton({ id, index }: { id: string; index: number }) {
  switch (id) {
    case 'select': return <div className="flex h-5 items-center justify-center"><Skeleton className="h-3.5 w-3.5 rounded-[3px]" /></div>
    case 'username': return (
      <div className="flex items-center gap-x-2 px-0.5 py-1">
        <Skeleton className="h-4 w-4 shrink-0 rounded-full" />
        <Skeleton className={cn('h-4', index % 3 === 0 ? 'w-20 md:w-24' : 'w-28 md:w-32')} />
      </div>
    )
    case 'status': return (
      <div className="flex flex-col gap-y-2 py-1">
        <Skeleton className="hidden h-7 w-[88px] rounded-full md:block" />
        <Skeleton className="h-6 w-9 rounded-full md:hidden" />
      </div>
    )
    case 'used_traffic': return <AdminTrafficSkeleton />
    case 'total_users': return (
      <div className="flex items-center gap-2"><Skeleton className="h-4 w-4" /><Skeleton className="h-4 w-12" /></div>
    )
    case 'actions': return <div className="flex items-center justify-center"><Skeleton className="h-7 w-7 rounded-sm" /></div>
    case 'chevron': return <div className="flex items-center justify-center"><Skeleton className="h-3.5 w-3.5 rounded-sm" /></div>
    default: return <Skeleton className="h-4 w-20" />
  }
}

function AdminTableLoading<TData extends AdminDetails>({ table, isRTL }: { table: TableInstance<TData>; isRTL: boolean }) {
  return <>
    {Array.from({ length: 10 }).map((_, index) =>
      <AdminSkeletonRow key={`admin-skeleton-${index}`} index={index} isRTL={isRTL} columns={table.getVisibleLeafColumns()} />,
    )}
  </>
}

function AdminSkeletonRow({ index, isRTL, columns }: { index: number; isRTL: boolean; columns: { id: string }[] }) {
  return (
    <TableRow className="border-b">
      {columns.map(column => (
        <TableCell key={`${column.id}-${index}`} className={adminCellClassName(column.id, isRTL, true)}>
          <AdminCellSkeleton id={column.id} index={index} />
        </TableCell>
      ))}
    </TableRow>
  )
}

function AdminTableEmpty({ columns }: { columns: number }) {
  const { t } = useTranslation()
  return <TableRow><TableCell colSpan={columns} className="h-24 text-center">
    <span className="text-muted-foreground">{t('noResults')}</span>
  </TableCell></TableRow>
}

function adminSelectionState(ids: number[]): RowSelectionState {
  return Object.fromEntries(ids.map(id => [String(id), true]))
}

function useAdminTableSelection(ids: number[], onSelectionChange: DataTableProps<AdminDetails>['onSelectionChange']) {
  const rowSelection = adminSelectionState(ids)
  const handleRowSelectionChange = (updater: RowSelectionState | ((old: RowSelectionState) => RowSelectionState)) => {
    const next = typeof updater === 'function' ? updater(rowSelection) : updater
    onSelectionChange?.(Object.entries(next).filter(([, selected]) => selected).map(([rowId]) => Number(rowId)))
  }
  return { rowSelection, handleRowSelectionChange }
}

const ignoredRowControls = '.chevron, [data-role="row-selector"], button, [role="menu"], [role="menuitem"], [data-radix-popper-content-wrapper]'

function useAdminRowActivation(onEdit: ExpandedAdminProps['onEdit']) {
  const [expandedRow, setExpandedRow] = useState<string | null>(null)
  const toggle = useCallback((rowId: string) => setExpandedRow(previous => previous === rowId ? null : rowId), [])
  const activate = useCallback((event: MouseEvent, row: AdminDetails) => {
    if ((event.target as HTMLElement).closest(ignoredRowControls)) return
    if (window.innerWidth < 768) toggle(adminRowId(row))
    else onEdit?.(row)
  }, [onEdit, toggle])
  return { expandedRow, toggle, activate }
}

type AdminRowController = ReturnType<typeof useAdminRowActivation>

function AdminExpandChevron({ expanded, rowId, toggle }: { expanded: boolean; rowId: string; toggle: AdminRowController['toggle'] }) {
  const { t } = useTranslation()
  return (
    <button type="button" className="chevron flex cursor-pointer items-center justify-center" aria-expanded={expanded}
      aria-label={expanded ? t('admins.collapseDetails') : t('admins.expandDetails')} onClick={event => {
      event.stopPropagation()
      toggle(rowId)
    }}>
      <ChevronDown aria-hidden="true" className={cn('h-3.5 w-3.5', expanded && 'rotate-180')} />
    </button>
  )
}

function AdminTableDataRow<TData extends AdminDetails>({ row, props, controller, isRTL }: {
  row: Row<TData>; props: DataTableProps<TData>; controller: AdminRowController; isRTL: boolean
}) {
  const expanded = controller.expandedRow === row.id
  const selection = row.getIsSelected() ? 'selected' : undefined
  return <>
    <TableRow className={cn('cursor-pointer border-b md:cursor-default', expanded && 'border-transparent')}
      onClick={event => controller.activate(event, row.original)} data-state={selection}>
      {row.getVisibleCells().map(cell => (
        <TableCell key={cell.id} data-role={cell.column.id === 'select' ? 'row-selector' : undefined}
          className={adminCellClassName(cell.column.id, isRTL)}>
          {cell.column.id === 'chevron'
            ? <AdminExpandChevron expanded={expanded} rowId={row.id} toggle={controller.toggle} />
            : flexRender(cell.column.columnDef.cell, cell.getContext())}
        </TableCell>
      ))}
    </TableRow>
    {expanded && <TableRow className="border-b border-transparent md:hidden" data-state={selection}>
      <TableCell colSpan={props.columns.length} className="p-0 text-sm">
        <ExpandedRowContent row={row.original} onEdit={props.onEdit} onDelete={props.onDelete}
          onResetUsage={props.onResetUsage} onToggleStatus={props.onToggleStatus} currentAdminUsername={props.currentAdminUsername}
          canPreviewSubscriptions={props.canPreviewSubscriptions} />
      </TableCell>
    </TableRow>}
  </>
}

function AdminTableBody<TData extends AdminDetails>({ table, props, controller, isRTL }: {
  table: TableInstance<TData>; props: DataTableProps<TData>; controller: AdminRowController; isRTL: boolean
}) {
  if (props.isLoading || props.isFetching) return <AdminTableLoading table={table} isRTL={isRTL} />
  const rows = table.getRowModel().rows
  if (!rows.length) return <AdminTableEmpty columns={props.columns.length} />
  return <>{rows.map(row => <AdminTableDataRow key={row.id} row={row} props={props} controller={controller} isRTL={isRTL} />)}</>
}

function adminRowId(row: AdminDetails) {
  return row.id === undefined || row.id === null ? 'unavailable:' + row.username : String(row.id)
}

export function DataTable<TData extends AdminDetails>(props: DataTableProps<TData>) {
  const { columns, data, currentAdminUsername, onEdit, onSelectionChange, selectedIds = [], enableSelection = true } = props
  const { rowSelection, handleRowSelectionChange } = useAdminTableSelection(selectedIds, onSelectionChange)
  const table = useReactTable({
    data, columns, getRowId: adminRowId, getCoreRowModel: getCoreRowModel(),
    enableRowSelection: row => enableSelection && typeof row.original.id === 'number' && !isOwner(row.original) && row.original.username !== currentAdminUsername,
    onRowSelectionChange: handleRowSelectionChange, state: { rowSelection },
  })
  const isRTL = useDirDetection() === 'rtl'
  const controller = useAdminRowActivation(onEdit)
  return (
    <div className="overflow-hidden rounded-md border">
      <Table dir={isRTL ? 'rtl' : 'ltr'}>
        <TableHeader>
          {table.getHeaderGroups().map(group => (
            <TableRow key={group.id} className="uppercase">
              {group.headers.map(header => <AdminTableHeaderCell key={header.id} header={header} isRTL={isRTL} />)}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody><AdminTableBody table={table} props={props} controller={controller} isRTL={isRTL} /></TableBody>
      </Table>
    </div>
  )
}
