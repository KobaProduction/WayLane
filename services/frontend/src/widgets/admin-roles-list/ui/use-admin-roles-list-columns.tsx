import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Crown, Shield, ShieldCheck } from 'lucide-react'

import { EditableTitleButton } from '@/shared/ui/editable-title-button'
import { Badge } from '@/shared/ui/badge'
import { ListColumn } from '@/shared/ui/list-generator'
import { cn } from '@/shared/lib/utils'
import { BUILT_IN_ROLE_IDS, countEnabledPermissions, type AdminRoleResponse } from '@/entities/admin-role'
import { AdminRoleActionsMenu } from '@/features/admin-roles'

interface UseAdminRolesListColumnsProps {
  onEdit: (role: AdminRoleResponse, source?: HTMLElement | null) => void
  onDuplicate: (role: AdminRoleResponse) => void
}

function AdminRoleNameCell({ role, onEdit }: { role: AdminRoleResponse; onEdit: UseAdminRolesListColumnsProps['onEdit'] }) {
  const { t } = useTranslation()
  const builtIn = BUILT_IN_ROLE_IDS.has(role.id) && !role.is_owner
  const RoleIcon = role.is_owner ? Crown : builtIn ? ShieldCheck : Shield
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full', role.is_owner ? 'bg-violet-500/10 text-violet-500' : 'bg-primary/10 text-primary')}>
        <RoleIcon className="h-3.5 w-3.5" />
      </div>
      <EditableTitleButton title={t(`adminRoles.names.${role.name}`, { defaultValue: role.name })} onEdit={() => onEdit(role)} />
      {role.is_owner && (
        <Badge variant="secondary" className="shrink-0 text-[10px]">
          {t('adminRoles.ownerRole', { defaultValue: 'owner' })}
        </Badge>
      )}
      {builtIn && (
        <Badge variant="outline" className="shrink-0 text-[10px]">
          {t('adminRoles.builtInRole', { defaultValue: 'built-in' })}
        </Badge>
      )}
    </div>
  )
}

function roleSummaryColumns(t: ReturnType<typeof useTranslation>['t'], onEdit: UseAdminRolesListColumnsProps['onEdit']): ListColumn<AdminRoleResponse>[] {
  return [
    { id: 'name', header: t('name', { defaultValue: 'Name' }), width: '3fr', cell: role => <AdminRoleNameCell role={role} onEdit={onEdit} /> },
    {
      id: 'permissions', header: t('adminRoles.permissions', { defaultValue: 'Permissions' }), width: '1fr',
      cell: role => <span className="text-muted-foreground truncate text-xs">{countEnabledPermissions(role.permissions)}</span>, hideOnMobile: true,
    },
    {
      id: 'limits', header: t('adminRoles.limits', { defaultValue: 'Limits' }), width: '1fr',
      cell: role => <span className="text-muted-foreground truncate text-xs">{Object.keys(role.limits || {}).length}</span>, hideOnMobile: true,
    },
  ]
}

export const useAdminRolesListColumns = ({ onEdit, onDuplicate }: UseAdminRolesListColumnsProps) => {
  const { t } = useTranslation()
  return useMemo<ListColumn<AdminRoleResponse>[]>(() => [
    ...roleSummaryColumns(t, onEdit),
    {
      id: 'actions', header: '', width: '64px', align: 'end', hideOnMobile: true,
      cell: role => <AdminRoleActionsMenu role={role} onEdit={onEdit} onDuplicate={onDuplicate} />,
    },
  ], [t, onEdit, onDuplicate])
}
