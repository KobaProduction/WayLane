import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { UniqueIdentifier } from '@dnd-kit/core'
import { BaseHost } from '@/shared/api/generated'
import { Card } from '@/shared/ui/card'
import { ChevronsLeftRightEllipsis, CloudCog, GripVertical } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import { HostActionsMenu } from '@/features/manage-host'
import type { ReactNode } from 'react'
import { HostAddressValue } from './host-address-value'

interface SortableHostProps {
  host: BaseHost
  onEdit: (host: BaseHost) => void
  onDuplicate: (host: BaseHost) => Promise<void>
  onDataChanged?: () => void // New callback for notifying parent about data changes
  disabled?: boolean // Disable drag and drop when updating priorities
  canUpdate?: boolean
  canCreate?: boolean
  selectionControl?: ReactNode
  selected?: boolean
}

type HostCardSummaryProps = {
  host: BaseHost
  dir: ReturnType<typeof useDirDetection>
  selectionControl?: ReactNode
  t: ReturnType<typeof useTranslation>['t']
}

function HostCardSummary({ host, dir, selectionControl, t }: HostCardSummaryProps) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-2">
        {selectionControl}
        <div className={cn('min-h-2 min-w-2 rounded-full', host.is_disabled ? 'bg-red-500' : 'bg-green-500')} />
        <div className="truncate font-medium">{host.remark ?? ''}</div>
      </div>
      <div className={cn('flex items-center gap-1', dir === 'rtl' && 'justify-start')}>
        <ChevronsLeftRightEllipsis className="text-muted-foreground h-4 w-4" />
        <div dir="ltr" className="text-muted-foreground truncate text-sm">
          <HostAddressValue host={host} />
        </div>
      </div>
      <div className="text-muted-foreground flex items-center gap-1 truncate text-sm">
        <CloudCog className="h-4 w-4" />
        <span>{t('inbound')}: </span>
        <span dir="ltr">{host.inbound_tag ?? ''}</span>
      </div>
    </div>
  )
}

type DragHandleProps = { dragDisabled: boolean; cursor: string; listeners: ReturnType<typeof useSortable>['listeners'] }

function HostDragHandle({ dragDisabled, cursor, listeners }: DragHandleProps) {
  return (
    <button
      type="button"
      style={{ cursor: dragDisabled ? 'not-allowed' : cursor }}
      className={cn('touch-none transition-opacity', dragDisabled ? 'cursor-not-allowed opacity-30' : 'opacity-50 group-hover:opacity-100')}
      {...(dragDisabled ? {} : listeners)}
      disabled={dragDisabled}
    >
      <GripVertical className="h-5 w-5" />
      <span className="sr-only">Drag to reorder</span>
    </button>
  )
}

type SortableCardProps = SortableHostProps & { id: UniqueIdentifier; dir: HostCardSummaryProps['dir']; t: HostCardSummaryProps['t'] }

function SortableHostCard({ id, dir, t, host, onEdit, onDuplicate, onDataChanged, disabled = false, canUpdate = true, canCreate = true, selectionControl, selected = false }: SortableCardProps) {
  const dragDisabled = disabled || !canUpdate
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: dragDisabled })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 2 : 1,
    opacity: isDragging ? 0.8 : 1,
  }
  const cursor = isDragging ? 'grabbing' : 'grab'

  return (
    <div ref={setNodeRef} className="cursor-default" style={style} {...attributes}>
      <Card
        className={cn('group relative h-full p-4 transition-colors', canUpdate && 'hover:bg-accent cursor-pointer', selected && 'border-primary/50 bg-accent/30')}
        onClick={() => {
          if (canUpdate) onEdit(host)
        }}
      >
        <div className="flex items-start gap-3">
          <HostDragHandle {...{ dragDisabled, cursor, listeners }} />
          <HostCardSummary {...{ host, dir, selectionControl, t }} />
          <HostActionsMenu host={host} onEdit={onEdit} onDuplicate={onDuplicate} onDataChanged={onDataChanged} canUpdate={canUpdate} canCreate={canCreate} />
        </div>
      </Card>
    </div>
  )
}

export default function SortableHost(props: SortableHostProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const id = props.host.id
  if (!id) return null
  return <SortableHostCard {...props} {...{ id, dir, t }} />
}
