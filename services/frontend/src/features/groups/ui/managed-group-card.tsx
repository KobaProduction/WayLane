import type { ReactNode } from 'react'
import { GroupCard } from '@/entities/group'
import type { GroupResponse } from '@/shared/api/generated'
import GroupActionsMenu from './group-actions-menu'

interface Props {
  onOpen?: (group: GroupResponse) => void
  group: GroupResponse
  onEdit: (group: GroupResponse) => void
  onToggleStatus: (group: GroupResponse) => Promise<void>
  canUpdate: boolean
  canDelete: boolean
  selectionControl?: ReactNode
  selected?: boolean
}

export function ManagedGroupCard({ group, onOpen, onEdit, onToggleStatus, canUpdate, canDelete, ...selection }: Props) {
  return (
    <GroupCard group={group} {...selection} onEdit={onOpen ? () => onOpen(group) : canUpdate ? () => onEdit(group) : undefined}
      actions={canUpdate || canDelete ? <div onClick={event => event.stopPropagation()}>
        <GroupActionsMenu group={group} onEdit={onEdit} onToggleStatus={onToggleStatus} canUpdate={canUpdate} canDelete={canDelete} />
      </div> : null}
    />
  )
}
