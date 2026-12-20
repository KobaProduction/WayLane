import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ListColumn } from '@/shared/ui/list-generator'
import { GroupResponse } from '@/shared/api/generated'
import { GroupStatus, GroupSubscriptionCount, GroupInbounds } from '@/entities/group'
import GroupActionsMenu from './group-actions-menu'

interface UseGroupsListColumnsProps {
  onOpen?: (group: GroupResponse) => void
  onEdit: (group: GroupResponse) => void
  onToggleStatus: (group: GroupResponse) => Promise<void>
  canUpdate?: boolean
  canDelete?: boolean
}

type Text = ReturnType<typeof useTranslation>['t']

function nameColumn(t: Text, onEdit?: UseGroupsListColumnsProps['onEdit']): ListColumn<GroupResponse> {
  return {
    id: 'name',
    header: t('name'),
    width: '3fr',
    cell: group => (
      <div className="min-w-0 space-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <GroupStatus disabled={group.is_disabled} iconOnly />
          {onEdit ? <button type="button" className="truncate rounded text-start font-medium focus-visible:outline-2"
            onClick={event => { event.stopPropagation(); onEdit(group) }}>{group.name}</button> :
            <span className="truncate font-medium">{group.name}</span>}
        </div>
        <div className="md:hidden"><GroupInbounds tags={group.inbound_tags} /></div>
      </div>
    ),
  }
}

function inboundsColumn(t: Text): ListColumn<GroupResponse> {
  return {
    id: 'inbounds',
    header: t('inbounds', { defaultValue: t('inbound') }),
    width: '2fr',
    cell: group => <GroupInbounds tags={group.inbound_tags} />,
    hideOnMobile: true,
  }
}

function subscriptionCountColumn(t: Text): ListColumn<GroupResponse> {
  return {
    id: 'subscriptionCount',
    header: t('groupCatalog.subscriptionCount'),
    width: '1fr',
    cell: group => <span className="text-muted-foreground truncate text-xs"><GroupSubscriptionCount group={group} /></span>,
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

export const useGroupsListColumns = ({ onOpen, onEdit, onToggleStatus, canUpdate = true, canDelete = true }: UseGroupsListColumnsProps) => {
  const { t } = useTranslation()
  return useMemo(() => [
    nameColumn(t, onOpen ?? (canUpdate ? onEdit : undefined)),
    inboundsColumn(t),
    subscriptionCountColumn(t),
    ...(canUpdate || canDelete ? [actionsColumn(onEdit, onToggleStatus, canUpdate, canDelete)] : []),
  ], [t, onOpen, onEdit, onToggleStatus, canUpdate, canDelete])
}
