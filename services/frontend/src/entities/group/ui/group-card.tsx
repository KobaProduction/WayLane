import type { ReactNode } from 'react'
import { Card } from '@/shared/ui/card'
import { GroupResponse } from '@/shared/api/generated'
import { useTranslation } from 'react-i18next'
import { cn } from '@/shared/lib/utils'

interface Props {
  group: GroupResponse
  onEdit?: () => void
  selectionControl?: ReactNode
  actions?: ReactNode
  selected?: boolean
}

export function GroupCard({ group, onEdit, selectionControl, actions, selected = false }: Props) {
  const { t } = useTranslation()
  return (
    <Card
      className={cn('group relative px-4 py-5 transition-colors', onEdit && 'hover:bg-accent cursor-pointer', selected && 'border-primary/50 bg-accent/30')}
      onClick={onEdit}
    >
        <div className="flex items-start gap-3">
          {selectionControl ? <div className="pt-1">{selectionControl}</div> : null}
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <div className={cn('min-h-2 min-w-2 flex-shrink-0 rounded-full', group.is_disabled ? 'bg-red-500' : 'bg-green-500')} />
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <div className="min-w-0 truncate font-medium">{group.name}</div>
                  <div className="text-muted-foreground flex-shrink-0 font-mono text-xs">({group.inbound_tags?.length || 0})</div>
                </div>
              </div>
              <div className="text-muted-foreground min-w-0 truncate text-sm">
                {t('admins.total.users')}: {group.total_users || 0}
              </div>
            </div>
          {actions}
          </div>
        </div>
    </Card>
  )
}
