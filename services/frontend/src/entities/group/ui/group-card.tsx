import type { ReactNode } from 'react'
import { Card } from '@/shared/ui/card'
import { GroupResponse } from '@/shared/api/generated'
import { useTranslation } from 'react-i18next'
import { cn } from '@/shared/lib/utils'
import { GroupInbounds } from './group-inbounds'
import { GroupStatus } from './group-status'
import { GroupSubscriptionCount } from './group-subscription-count'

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
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {onEdit ? <button type="button" className="min-w-0 truncate rounded text-start font-medium focus-visible:outline-2"
                    onClick={event => { event.stopPropagation(); onEdit() }}>{group.name}</button> :
                    <div className="min-w-0 truncate font-medium">{group.name}</div>}
                </div>
              </div>
              <div className="my-1.5"><GroupInbounds tags={group.inbound_tags} /></div>
              <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 text-sm">
                <GroupStatus disabled={group.is_disabled} />
                <span>{t('groupCatalog.subscriptionCount')}: <GroupSubscriptionCount group={group} /></span>
              </div>
            </div>
          {actions}
          </div>
        </div>
    </Card>
  )
}
