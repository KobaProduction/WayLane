import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Calendar as CalendarIcon, KeyRound, MoreVertical, Pencil, RotateCcw, ShieldCheck, Trash2, UserRound } from 'lucide-react'

import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { ListColumn, ListGenerator } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { Skeleton } from '@/shared/ui/skeleton'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { cn } from '@/shared/lib/utils'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { countEnabledResources } from '../model/permission-summary'
import { type APIKeyResponse, type RolePermissions, useGetAdminsSimple } from '@/shared/api/generated'
import { countEnabledPermissions, type RolePermissionFormMap } from '@/entities/admin-role'
import { AdminStatusBadge } from '@/entities/administrator'
import { dateUtils } from '@/shared/lib/dateFormatter'
import { formatDateByLocale } from '@/shared/lib/datePickerUtils'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'

interface ApiKeysTableProps {
  onEdit: (apiKey: APIKeyResponse) => void
  onDelete: (apiKey: APIKeyResponse) => void
  onRevoke: (apiKey: APIKeyResponse) => void
  isCardView?: boolean
  apiKeys: APIKeyResponse[]
  isLoading: boolean
  canUpdate?: boolean
  canDelete?: boolean
  enableSelection?: boolean
  selectedRowIds?: number[]
  onSelectionChange?: (ids: number[]) => void
}


function ApiKeyActionsMenu({
  apiKey,
  onEdit,
  onDelete,
  onRevoke,
  canUpdate = true,
  canDelete = true,
}: {
  apiKey: APIKeyResponse
  onEdit: (apiKey: APIKeyResponse) => void
  onDelete: (apiKey: APIKeyResponse) => void
  onRevoke: (apiKey: APIKeyResponse) => void
  canUpdate?: boolean
  canDelete?: boolean
}) {
  const { t } = useTranslation()
  const dir = useDirDetection()

  if (!canUpdate && !canDelete) return null

  return (
    <div onClick={event => event.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="h-8 w-8">
            <MoreVertical className="!h-3.5 !w-3.5" />
            <span className="sr-only">{t('actions')}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={dir === 'rtl' ? 'start' : 'end'}>
          {canUpdate && (
            <DropdownMenuItem
              onSelect={event => {
                event.preventDefault()
                event.stopPropagation()
                onEdit(apiKey)
              }}
            >
              <Pencil className={cn('h-4 w-4 shrink-0', dir === 'rtl' ? 'ml-2' : 'mr-2')} />
              <span className="min-w-0 truncate">{t('edit')}</span>
            </DropdownMenuItem>
          )}
          {canDelete && (
            <>
              <DropdownMenuItem
                onSelect={event => {
                  event.preventDefault()
                  event.stopPropagation()
                  onRevoke(apiKey)
                }}
              >
                <RotateCcw className={cn('h-4 w-4 shrink-0', dir === 'rtl' ? 'ml-2' : 'mr-2')} />
                <span className="min-w-0 truncate">{t('apiKeys.revoke')}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive"
                onSelect={event => {
                  event.preventDefault()
                  event.stopPropagation()
                  onDelete(apiKey)
                }}
              >
                <Trash2 className={cn('h-4 w-4 shrink-0', dir === 'rtl' ? 'ml-2' : 'mr-2')} />
                <span className="min-w-0 truncate">{t('delete')}</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function formatApiKeyExpireDate(date: string | number | Date, language: string): string {
  return formatDateByLocale(dateUtils.toDayjs(date).toDate(), language.toLowerCase().startsWith('fa'), true)
}

function ApiKeyStatusBadge({ apiKey, compactOnMobile = true }: { apiKey: APIKeyResponse; compactOnMobile?: boolean }) {
  const { t } = useTranslation()
  const status = apiKey.is_expired ? 'expired' : apiKey.status || 'active'

  return (
    <div className="flex flex-col gap-y-2 py-1">
      <div className={cn(compactOnMobile && 'hidden md:block')}>
        <AdminStatusBadge isSudo={false} status={status} label={t(`status.${status}`, { defaultValue: status })} />
      </div>
      {compactOnMobile ? (
        <div className="md:hidden">
          <AdminStatusBadge compact isSudo={false} status={status} />
        </div>
      ) : null}
    </div>
  )
}

function ApiKeyPermissionsSummary({ apiKey, compact = false }: { apiKey: APIKeyResponse; compact?: boolean }) {
  const { t } = useTranslation()

  if (apiKey.inherit_permissions) {
    return (
      <Badge variant="secondary" className="w-fit shrink-0 text-[10px] font-medium">
        {t('apiKeys.inherited', { defaultValue: 'Inherited' })}
      </Badge>
    )
  }

  const permissions = apiKey.permissions as RolePermissions | undefined
  const resourceCount = countEnabledResources(permissions)
  const actionCount = countEnabledPermissions(permissions as RolePermissionFormMap | undefined)

  if (compact) {
    return (
      <span className="truncate leading-none">
        {resourceCount} {t('resources', { defaultValue: 'resources' })} / {actionCount} {t('actions', { defaultValue: 'actions' })}
      </span>
    )
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px] font-normal">
        {resourceCount} {t('resources', { defaultValue: 'resources' })}
      </Badge>
      <Badge variant="secondary" className="h-5 shrink-0 px-1.5 text-[10px] font-normal">
        {actionCount} {t('actions', { defaultValue: 'actions' })}
      </Badge>
    </div>
  )
}

function ApiKeyCard({
  apiKey,
  adminName,
  onEdit,
  onDelete,
  onRevoke,
  canUpdate = true,
  canDelete = true,
  selectionControl,
  selected = false,
}: {
  apiKey: APIKeyResponse
  adminName?: string
  onEdit: (apiKey: APIKeyResponse) => void
  onDelete: (apiKey: APIKeyResponse) => void
  onRevoke: (apiKey: APIKeyResponse) => void
  canUpdate?: boolean
  canDelete?: boolean
  selectionControl?: ReactNode
  selected?: boolean
}) {
  const { t, i18n } = useTranslation()
  const isActive = apiKey.status === 'active' && !apiKey.is_expired

  return (
    <Card
      className={cn(
        'group bg-background relative overflow-hidden rounded-md px-3.5 py-3 transition-colors sm:px-4',
        canUpdate && 'hover:bg-muted/40 cursor-pointer',
        selected && 'border-primary/50 bg-muted/40',
        apiKey.is_expired && 'border-amber-500/30',
      )}
      onClick={() => {
        if (canUpdate) onEdit(apiKey)
      }}
    >
      <div className="flex min-w-0 items-start gap-3">
        {selectionControl ? <div className="pt-1">{selectionControl}</div> : null}
        <div className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md', isActive ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
          <KeyRound className="h-4 w-4" />
        </div>

        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span dir="auto" className="min-w-0 truncate text-sm font-medium">{apiKey.name}</span>
                {adminName ? (
                  <Badge variant="outline" className="flex max-w-32 shrink-0 items-center gap-1 px-1.5 text-[10px] font-normal opacity-80 sm:max-w-36">
                    <UserRound className="h-3 w-3 shrink-0" />
                    <span dir="auto" className="min-w-0 truncate">{adminName}</span>
                  </Badge>
                ) : null}
              </div>
              {apiKey.api_key_trimmed ? (
                <code dir="ltr" className="bg-muted/80 inline-block max-w-full truncate rounded px-1.5 py-0.5 font-mono text-xs">{apiKey.api_key_trimmed}</code>
              ) : (
                <span className="text-muted-foreground text-xs">-</span>
              )}
            </div>

            <div className="flex shrink-0 items-start gap-1.5">
              <ApiKeyStatusBadge apiKey={apiKey} />
              <ApiKeyActionsMenu apiKey={apiKey} onEdit={onEdit} onDelete={onDelete} onRevoke={onRevoke} canUpdate={canUpdate} canDelete={canDelete} />
            </div>
          </div>

          <div className="border-border/70 grid gap-2 border-t pt-2 text-xs sm:grid-cols-2">
            <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 leading-none">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <ApiKeyPermissionsSummary apiKey={apiKey} compact />
            </div>
            <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 leading-none sm:justify-end">
              <CalendarIcon className="h-3.5 w-3.5 shrink-0" />
              <span dir="ltr" className={cn('truncate', apiKey.is_expired && 'text-destructive font-medium')}>{apiKey.expire_date ? formatApiKeyExpireDate(apiKey.expire_date, i18n.language) : t('never')}</span>
            </div>
          </div>
        </div>
      </div>
    </Card>
  )
}

function useApiKeyAdminNames() {
  const { admin } = useAdmin()
  const enabled = hasPermission(admin, 'admins', 'read_simple')
  const query = useGetAdminsSimple(undefined, { query: { enabled } })
  return useMemo(() => {
    const names = new Map<number, string>()
    if (admin?.id) names.set(admin.id, admin.username)
    if (enabled) {
      for (const item of query.data?.admins || []) names.set(item.id, item.username)
    }
    return names
  }, [admin?.id, admin?.username, query.data?.admins, enabled])
}

type KeyTranslation = ReturnType<typeof useTranslation>['t']
type KeyColumn = ListColumn<APIKeyResponse>
type KeyActions = Pick<ApiKeysTableProps, 'onDelete' | 'onEdit' | 'onRevoke' | 'canDelete' | 'canUpdate'>

function ApiKeyNameCell({ apiKey, adminName }: { apiKey: APIKeyResponse; adminName?: string }) {
  return (
    <div className="flex min-w-0 items-start gap-x-2 px-0.5 py-1">
      <div className="pt-0.5">
        <KeyRound className={cn('h-4 w-4 shrink-0', apiKey.status === 'active' && !apiKey.is_expired ? 'text-primary' : 'text-muted-foreground/70')} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-y-1 overflow-hidden">
        <div className="flex min-w-0 items-center gap-x-1.5 overflow-hidden">
          <span dir="auto" className="overflow-hidden text-sm font-medium text-ellipsis whitespace-nowrap">{apiKey.name}</span>
          {adminName ? (
            <Badge variant="outline" className="flex max-w-28 shrink-0 items-center gap-1 px-1.5 text-[10px] font-normal opacity-80">
              <UserRound className="h-3 w-3 shrink-0" />
              <span dir="auto" className="min-w-0 truncate">{adminName}</span>
            </Badge>
          ) : null}
        </div>
        {apiKey.api_key_trimmed ? (
          <code dir="ltr" className="bg-muted/80 inline-block max-w-full truncate rounded px-1.5 py-0.5 font-mono text-xs md:hidden">{apiKey.api_key_trimmed}</code>
        ) : null}
      </div>
    </div>
  )
}

function ApiKeyTruncatedSecret({ apiKey }: { apiKey: APIKeyResponse }) {
  return apiKey.api_key_trimmed
    ? <code dir="ltr" className="bg-muted/80 inline-block max-w-full truncate rounded px-1.5 py-0.5 font-mono text-xs">{apiKey.api_key_trimmed}</code>
    : <span className="text-muted-foreground">-</span>
}

function apiKeyIdentityColumns(t: KeyTranslation, adminNames: Map<number, string>): KeyColumn[] {
  return [
    {
      id: 'name', header: t('apiKeys.name'), width: 'minmax(14rem, 2fr)', mobileWidth: 'minmax(0, 1fr)',
      skeletonClassName: 'w-40', cell: apiKey => <ApiKeyNameCell apiKey={apiKey} adminName={adminNames.get(apiKey.admin_id)} />,
    },
    {
      id: 'key', header: t('apiKeys.key', { defaultValue: 'API Key' }), width: 'minmax(10rem, 1.2fr)',
      hideOnMobile: true, hideInMobileDetails: true, skeletonClassName: 'w-32',
      cell: apiKey => <ApiKeyTruncatedSecret apiKey={apiKey} />,
    },
  ]
}

function ApiKeyExpirationCell({ apiKey, language, never }: { apiKey: APIKeyResponse; language: string; never: string }) {
  return (
    <span dir="ltr" className={cn('text-muted-foreground truncate text-sm', apiKey.is_expired && 'font-medium text-amber-600 dark:text-amber-400')}>
      {apiKey.expire_date ? formatApiKeyExpireDate(apiKey.expire_date, language) : never}
    </span>
  )
}

function apiKeyStateColumns(t: KeyTranslation, language: string): KeyColumn[] {
  return [
    {
      id: 'permissions', header: t('adminRoles.permissions', { defaultValue: 'Permissions' }), width: 'minmax(9rem, 1.2fr)',
      hideOnMobile: true, skeletonClassName: 'w-28',
      cell: apiKey => <ApiKeyPermissionsSummary apiKey={apiKey} />,
    },
    {
      id: 'status', header: t('apiKeys.status'), width: '7.5rem',
      hideOnMobile: true, skeletonClassName: 'h-7 w-[88px] rounded-full',
      cell: apiKey => <ApiKeyStatusBadge apiKey={apiKey} compactOnMobile={false} />,
    },
    {
      id: 'expire_date', header: t('apiKeys.expireDate'), width: 'minmax(9rem, 1fr)',
      hideOnMobile: true, skeletonClassName: 'w-24',
      cell: apiKey => <ApiKeyExpirationCell apiKey={apiKey} language={language} never={t('never')} />,
    },
  ]
}

function apiKeyActionColumns(actions: KeyActions): KeyColumn[] {
  if (!actions.canUpdate && !actions.canDelete) return []
  return [{
    id: 'actions', header: '', width: '56px', align: 'center', hideOnMobile: true, skeletonClassName: 'w-8',
    cell: apiKey => <ApiKeyActionsMenu apiKey={apiKey} {...actions} />,
  }]
}

function useApiKeyColumns(adminNames: Map<number, string>, { onEdit, onDelete, onRevoke, canUpdate, canDelete }: KeyActions) {
  const { t, i18n } = useTranslation()
  return useMemo(() => [
    ...apiKeyIdentityColumns(t, adminNames),
    ...apiKeyStateColumns(t, i18n.language),
    ...apiKeyActionColumns({ onEdit, onDelete, onRevoke, canUpdate, canDelete }),
  ], [adminNames, canDelete, canUpdate, i18n.language, onDelete, onEdit, onRevoke, t])
}

function ApiKeyCardSkeleton() {
  return (
    <Card className="rounded-md px-3 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 gap-3">
          <Skeleton className="mt-0.5 h-4 w-4 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-4 w-40" />
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="h-4 w-36" />
            </div>
          </div>
        </div>
        <div className="space-y-2">
          <Skeleton className="h-8 w-8 shrink-0 rounded-md" />
          <Skeleton className="h-6 w-9 rounded-full md:w-[88px]" />
        </div>
      </div>
    </Card>
  )
}

export default function ApiKeysTable({
  onEdit, onDelete, onRevoke, isCardView = false, apiKeys, isLoading,
  canUpdate = true, canDelete = true, enableSelection = false, selectedRowIds = [], onSelectionChange,
}: ApiKeysTableProps) {
  const adminNames = useApiKeyAdminNames()
  const actions = { onEdit, onDelete, onRevoke, canUpdate, canDelete }
  const columns = useApiKeyColumns(adminNames, actions)
  const onSelect = (ids: (number | string)[]) => onSelectionChange?.(ids.map(Number))
  if (isCardView) {
    return (
      <ListGeneratorGrid
        data={apiKeys} getRowId={apiKey => apiKey.id} isLoading={isLoading} loadingRows={6}
        className="gap-4" gridClassName="gap-3 md:grid-cols-2 xl:grid-cols-3"
        enableSelection={enableSelection} injectSelectionProps={enableSelection}
        selectedRowIds={selectedRowIds} onSelectionChange={onSelect} showEmptyState={false}
        renderItem={apiKey => <ApiKeyCard apiKey={apiKey} adminName={adminNames.get(apiKey.admin_id)} {...actions} />}
        renderSkeleton={index => <ApiKeyCardSkeleton key={index} />}
      />
    )
  }
  return (
    <ListGenerator
      data={apiKeys} columns={columns} getRowId={apiKey => apiKey.id} isLoading={isLoading} loadingRows={6}
      className="gap-1.5" rowClassName="py-2" onRowClick={canUpdate ? onEdit : undefined}
      enableSelection={enableSelection} selectedRowIds={selectedRowIds} onSelectionChange={onSelect} showEmptyState={false}
    />
  )
}
