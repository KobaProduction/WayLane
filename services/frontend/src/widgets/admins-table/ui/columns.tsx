import { ColumnDef, Row, Table } from '@tanstack/react-table'
import type { TFunction } from 'i18next'
import { ChevronDown, MoreVertical, Pen, Power, PowerOff, RefreshCw, Trash2, Ticket, UserRound, UserRoundKey } from 'lucide-react'
import { AdminSubscriptionPreviewMenuItem } from './admin-subscription-preview-menu-item'
import { Button } from '@/shared/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { AdminStatusBadge, getAdminStatus, type AdminDetails } from '@/entities/administrator'
import { UsageSliderCompact } from '@/entities/subscription'
import { Checkbox } from '@/shared/ui/checkbox'
import { cn } from '@/shared/lib/utils'
import { isOwner } from '@/entities/administrator'

interface ColumnSetupProps {
  t: TFunction
  handleSort: (column: string) => void
  filters: { sort?: string }
  currentAdminUsername?: string
  canPreviewSubscriptions: (id: number | null | undefined) => boolean
  onEdit?: (admin: AdminDetails) => void
  onDelete?: (admin: AdminDetails) => void
  toggleStatus?: (admin: AdminDetails) => void
  onResetUsage?: (admin: AdminDetails) => void
}

function AdminSortHeading({ column, label, options, className, desktopLabel }: {
  column: string; label: string; options: ColumnSetupProps; className?: string; desktopLabel?: string
}) {
  const { t, handleSort, filters } = options
  const handleClick = (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    handleSort(column)
  }
  return (
    <button type="button" onClick={handleClick} className={cn('flex w-full items-center gap-1', className)}>
      <div className="text-xs">
        {desktopLabel ? (
          <><span className="md:hidden">{t(label)}</span><span className="hidden md:inline">{t(desktopLabel)}</span></>
        ) : t(label)}
      </div>
      {(filters.sort === column || filters.sort === '-' + column) && (
        <ChevronDown size={16} className={cn('transition-transform duration-300', filters.sort === column ? 'rotate-180' : 'rotate-0')} />
      )}
    </button>
  )
}

const getAdminRoleIcon = (owner: boolean) => (owner ? UserRoundKey : UserRound)

function AdminUsernameCell({ row }: { row: Row<AdminDetails> }) {
  const RoleIcon = getAdminRoleIcon(isOwner(row.original))
  return (
    <div className="overflow-hidden pl-0 font-medium text-ellipsis whitespace-nowrap md:pl-1">
      <div className="flex items-start gap-x-2 px-0.5 py-1">
        <div className="pt-0.5">
          <RoleIcon className={getAdminStatus(row.original) === 'disabled' ? 'text-muted-foreground/60 h-4 w-4' : cn('h-4 w-4', isOwner(row.original) ? 'text-violet-500' : 'text-primary')} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-y-0.5 overflow-hidden text-ellipsis whitespace-nowrap">
          <div className="flex items-center gap-x-1.5 overflow-hidden">
            <span className="overflow-hidden text-sm font-medium text-ellipsis whitespace-nowrap">{row.getValue('username')}</span>
          </div>
        </div>
      </div>
    </div>
  )
}

function AdminSelectAllCell({ table, label }: { table: Table<AdminDetails>; label: string }) {
  return (
    <div className="flex h-5 items-center justify-center">
      <Checkbox
        aria-label={label}
        className="border-muted-foreground/40 data-[state=checked]:border-primary h-3.5 w-3.5 rounded-[3px]"
        checked={table.getIsAllPageRowsSelected() || (table.getIsSomePageRowsSelected() && 'indeterminate')}
        onCheckedChange={value => table.toggleAllPageRowsSelected(!!value)}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()}
      />
    </div>
  )
}

function AdminSelectRowCell({ row, label }: { row: Row<AdminDetails>; label: string }) {
  return (
    <div className="flex h-5 items-center justify-center">
      {row.getCanSelect() ? (
        <Checkbox
          aria-label={label}
          className="border-muted-foreground/40 bg-background data-[state=checked]:border-primary data-[state=indeterminate]:border-primary data-[state=checked]:bg-primary data-[state=indeterminate]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:text-primary-foreground h-3.5 w-3.5 rounded-[3px]"
          checked={row.getIsSelected()}
          onCheckedChange={value => row.toggleSelected(!!value)}
          onClick={event => event.stopPropagation()}
          onPointerDown={event => event.stopPropagation()}
          onKeyDown={event => event.stopPropagation()}
        />
      ) : (
        <div className="h-3.5 w-3.5" />
      )}
    </div>
  )
}

function AdminStatusCell({ row, t }: { row: Row<AdminDetails>; t: ColumnSetupProps['t'] }) {
  const status = getAdminStatus(row.original)
  return (
    <div className="flex flex-col gap-y-2 py-1">
      <div className="hidden md:block">
        <AdminStatusBadge isSudo={isOwner(row.original)} status={status} label={t(`status.${status}`)} />
      </div>
      <div className="md:hidden"><AdminStatusBadge compact isSudo={isOwner(row.original)} status={status} /></div>
    </div>
  )
}

export function adminSubscriptionLimit(admin: AdminDetails) {
  const overrideMax = admin.permission_overrides?.max_users
  if (typeof overrideMax === 'number' && overrideMax > 0) return overrideMax
  const roleMax = admin.role?.limits?.max_users
  return typeof roleMax === 'number' && roleMax > 0 ? roleMax : null
}

function AdminSubscriptionTotalCell({ row }: { row: Row<AdminDetails> }) {
  const total = (row.getValue('total_users') as number | null) || 0
  const maximum = adminSubscriptionLimit(row.original)
  return (
    <div className="flex items-center gap-2 whitespace-nowrap">
      <Ticket className="h-4 w-4" aria-hidden="true" />
      <span dir="ltr" className="text-xs">{total}{maximum != null ? ` / ${maximum}` : ''}</span>
    </div>
  )
}

function AdminUsedTrafficCell({ admin }: { admin: AdminDetails }) {
  return (
    <div className="flex w-full items-center justify-between gap-1 py-1">
      <UsageSliderCompact total={admin.data_limit} used={admin.used_traffic || 0}
        totalUsedTraffic={admin.lifetime_used_traffic ?? undefined} status={getAdminStatus(admin)} />
    </div>
  )
}

function adminStatusActions(admin: AdminDetails, options: ColumnSetupProps) {
  const owner = isOwner(admin)
  const canChangeStatus = !owner && admin.username !== options.currentAdminUsername && !!options.toggleStatus
  const nonDestructiveActionCount = Number(!!options.onEdit) + Number(!!options.onResetUsage) + Number(canChangeStatus) +
    Number(subscriptionPreviewTarget(admin, options) !== null)
  return { canChangeStatus, nonDestructiveActionCount, canDeleteAdmin: !owner && admin.username !== options.currentAdminUsername && !!options.onDelete }
}

function subscriptionPreviewTarget(admin: AdminDetails, options: ColumnSetupProps) {
  return admin.id && options.canPreviewSubscriptions(admin.id) ? admin.id : null
}

function DesktopAdminMenu({ admin, options }: { admin: AdminDetails; options: ColumnSetupProps }) {
  const { t, onEdit, onDelete, toggleStatus, onResetUsage } = options
  const { canChangeStatus, nonDestructiveActionCount, canDeleteAdmin } = adminStatusActions(admin, options)
  const isDisabled = getAdminStatus(admin) === 'disabled'
  if (nonDestructiveActionCount === 0 && !canDeleteAdmin) return null
  return (
    <div className="flex items-center justify-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={t('adminSubscriptionPreview.actions', { name: admin.username })}>
            <MoreVertical className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <AdminSubscriptionPreviewMenuItem adminId={subscriptionPreviewTarget(admin, options)} />
          {onEdit && (
            <DropdownMenuItem
              onSelect={e => {
                e.preventDefault()
                e.stopPropagation()
                onEdit(admin)
              }}
            >
              <Pen className="mr-2 h-4 w-4" />
              {t('edit')}
            </DropdownMenuItem>
          )}
          {onResetUsage && (
            <DropdownMenuItem
              onSelect={e => {
                e.preventDefault()
                e.stopPropagation()
                onResetUsage(admin)
              }}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              {t('adminSubscriptionPreview.accountsReset')}
            </DropdownMenuItem>
          )}
          {canChangeStatus && toggleStatus && (
            <DropdownMenuItem
              onSelect={e => {
                e.preventDefault()
                e.stopPropagation()
                toggleStatus(admin)
              }}
            >
              {isDisabled ? <Power className="mr-2 h-4 w-4" /> : <PowerOff className="mr-2 h-4 w-4" />}
              {t(isDisabled ? 'adminSubscriptionPreview.accountsEnable' : 'adminSubscriptionPreview.accountsDisable')}
            </DropdownMenuItem>
          )}
          {canDeleteAdmin && (
            <>
              {nonDestructiveActionCount > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem
                className="text-destructive"
                onSelect={e => {
                  e.preventDefault()
                  e.stopPropagation()
                  onDelete?.(admin)
                }}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                {t('adminSubscriptionPreview.accountsDelete')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function selectionColumn(t: ColumnSetupProps['t']): ColumnDef<AdminDetails> {
  return {
    id: 'select', header: ({ table }) => <AdminSelectAllCell table={table} label={t('selectAll')} />,
    cell: ({ row }) => <AdminSelectRowCell row={row} label={t('select')} />,
    enableSorting: false, enableHiding: false, size: 40,
  }
}

function sortingColumns(options: ColumnSetupProps): ColumnDef<AdminDetails>[] {
  return [
    { accessorKey: 'username', header: () => <AdminSortHeading column="username" label="username" options={options} />,
      cell: ({ row }) => <AdminUsernameCell row={row} /> },
    { id: 'status', header: () => <div className="flex items-center text-xs capitalize">{options.t('subscriptionsTable.status')}</div>,
      cell: ({ row }) => <AdminStatusCell row={row} t={options.t} /> },
    { accessorKey: 'total_users', header: () => <div className="flex items-center text-xs capitalize">{options.t('admins.total.subscriptions')}</div>,
      cell: ({ row }) => <AdminSubscriptionTotalCell row={row} /> },
    { accessorKey: 'used_traffic',
      header: () => <AdminSortHeading column="used_traffic" label="dataUsage" options={options} className="justify-start" desktopLabel="admins.used.traffic" />,
      cell: ({ row }) => <AdminUsedTrafficCell admin={row.original} /> },
  ]
}

export const setupColumns = (options: ColumnSetupProps): ColumnDef<AdminDetails>[] => [
  selectionColumn(options.t),
  ...sortingColumns(options),
  { id: 'actions', cell: ({ row }: { row: Row<AdminDetails> }) => <DesktopAdminMenu admin={row.original} options={options} /> },
  { id: 'chevron', cell: () => <div className="flex flex-wrap justify-between" /> },
]
