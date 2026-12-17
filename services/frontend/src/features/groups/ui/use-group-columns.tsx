import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ListColumn } from '@/shared/ui/list-generator'
import { GroupResponse } from '@/shared/api/generated'
import { cn } from '@/shared/lib/utils'
import GroupActionsMenu from './group-actions-menu'

interface UseGroupsListColumnsProps {
  onEdit: (group: GroupResponse) => void
  onToggleStatus: (group: GroupResponse) => Promise<void>
  canUpdate?: boolean
  canDelete?: boolean
}

type Text = ReturnType<typeof useTranslation>['t']

function nameColumn(t: Text): ListColumn<GroupResponse> {
  return {
    id: 'name',
    header: t('name'),
    width: '3fr',
    cell: group => (
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn('h-2 w-2 shrink-0 rounded-full', group.is_disabled ? 'bg-red-500' : 'bg-green-500')} />
        <span className="truncate font-medium">{group.name}</span>
      </div>
    ),
  }
}

function inboundsColumn(t: Text): ListColumn<GroupResponse> {
  return {
    id: 'inbounds',
    header: t('inbounds', { defaultValue: t('inbound') }),
    width: '1fr',
    cell: group => <span className="text-muted-foreground truncate text-xs">{group.inbound_tags?.length || 0}</span>,
    hideOnMobile: true,
  }
}

function usersColumn(t: Text): ListColumn<GroupResponse> {
  return {
    id: 'users',
    header: t('admins.total.users'),
    width: '1fr',
    cell: group => <span className="text-muted-foreground truncate text-xs">{group.total_users || 0}</span>,
    hideOnMobile: true,
  }
}

function actionsColumn(onEdit: Required<UseGroupsListColumnsProps>['onEdit'], onToggleStatus: Required<UseGroupsListColumnsProps>['onToggleStatus'], canUpdate: Required<UseGroupsListColumnsProps>['canUpdate'], canDelete: Required<UseGroupsListColumnsProps>['canDelete']): ListColumn<GroupResponse> {
  return {
    id: 'actions',
    header: '',
    width: '64px',
    align: 'end' as const,
    hideOnMobile: true,
    cell: (group: GroupResponse) => <GroupActionsMenu group={group} onEdit={onEdit} onToggleStatus={onToggleStatus} canUpdate={canUpdate} canDelete={canDelete} />,
  }
}

export const useGroupsListColumns = ({ onEdit, onToggleStatus, canUpdate = true, canDelete = true }: UseGroupsListColumnsProps) => {
  const { t } = useTranslation()
  return useMemo(() => [
    nameColumn(t),
    inboundsColumn(t),
    usersColumn(t),
    ...(canUpdate || canDelete ? [actionsColumn(onEdit, onToggleStatus, canUpdate, canDelete)] : []),
  ], [t, onEdit, onToggleStatus, canUpdate, canDelete])
}
