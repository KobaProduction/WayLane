import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/shared/ui/dropdown-menu'
import { Copy, Pencil, Trash2 } from 'lucide-react'
import { CatalogActionMenu } from './catalog-action-menu'

interface CoreActionsMenuProps<T> {
  children?: ReactNode
  core: T
  onEdit: (core: T) => void
  onDuplicate?: () => void
  onDelete?: () => void
  canUpdate?: boolean
  canCreate?: boolean
  canDelete?: boolean
  className?: string
}

export default function CoreActionsMenu<T extends { name: string }>({ core, onEdit, onDuplicate, onDelete, canUpdate = true, canCreate = true, canDelete = true, className, children }: CoreActionsMenuProps<T>) {
  const { t } = useTranslation()

  const handleDeleteClick = (event: Event) => {
    event.stopPropagation()
    if (!canDelete) return
    if (onDelete) {
      onDelete()
    }
  }

  const hasActions = children || canUpdate || (canCreate && !!onDuplicate) || (canDelete && !!onDelete)
  if (!hasActions) return null

  return (
    <CatalogActionMenu name={core.name} className={className}>
      {canUpdate && (
        <DropdownMenuItem
          onSelect={e => {
            e.stopPropagation()
            onEdit(core)
          }}
        >
          <Pencil className="mr-2 h-4 w-4" />
          {t('edit')}
        </DropdownMenuItem>
      )}
      {canCreate && onDuplicate && (
        <DropdownMenuItem
          onSelect={e => {
            e.stopPropagation()
            onDuplicate()
          }}
        >
          <Copy className="mr-2 h-4 w-4" />
          {t('duplicate')}
        </DropdownMenuItem>
      )}
      {children}
      {(children || canUpdate || (canCreate && onDuplicate)) && canDelete && onDelete && <DropdownMenuSeparator />}
      {canDelete && onDelete && (
        <DropdownMenuItem onSelect={handleDeleteClick} className="text-destructive">
          <Trash2 className="mr-2 h-4 w-4" />
          {t('delete')}
        </DropdownMenuItem>
      )}
    </CatalogActionMenu>
  )
}
