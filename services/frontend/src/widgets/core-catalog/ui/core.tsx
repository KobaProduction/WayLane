import { Card } from '@/shared/ui/card'
import { CoreResponse } from '@/shared/api/generated'
import CoreActionsMenu from './core-actions-menu'
import { cn } from '@/shared/lib/utils'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { configurationTypeLabel } from '@/entities/core-config'

interface CoreProps {
  core: CoreResponse
  onEdit: (core: CoreResponse) => void
  onDuplicate?: () => void
  onDelete?: () => void
  canUpdate?: boolean
  canCreate?: boolean
  canDelete?: boolean
  selectionControl?: ReactNode
  reorderControl?: ReactNode
  selected?: boolean
}

export default function Core({ core, onEdit, onDuplicate, onDelete, canUpdate = true, canCreate = true, canDelete = true, selectionControl, reorderControl, selected = false }: CoreProps) {
  const { t } = useTranslation()
  return (
    <Card
      className={cn('group relative h-full px-4 py-3 transition-colors', canUpdate && 'hover:bg-accent cursor-pointer', selected && 'border-primary/50 bg-accent/30')}
      onClick={() => {
        if (canUpdate) onEdit(core)
      }}
    >
      <div className="flex items-start gap-3">
        {reorderControl}
        {selectionControl ? <div className="pt-1">{selectionControl}</div> : null}
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="break-words font-medium">{core.name}</div>
            <div className="mt-1 text-xs text-muted-foreground">{configurationTypeLabel(core.type, core.config) ?? t('nodes.infrastructure.configurationTypeUnknown')}</div>
          </div>
          <CoreActionsMenu core={core} onEdit={onEdit} onDuplicate={onDuplicate} onDelete={onDelete} canUpdate={canUpdate} canCreate={canCreate} canDelete={canDelete} />
        </div>
      </div>
    </Card>
  )
}
