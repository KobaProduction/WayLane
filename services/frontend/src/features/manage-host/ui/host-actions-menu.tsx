import { useTranslation } from 'react-i18next'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Button } from '@/shared/ui/button'
import { Copy, MoreVertical, Pencil, Power, PowerOff, Trash2 } from 'lucide-react'
import { type BaseHost } from '@/shared/api/generated'
import { useHostMenuActions } from '../model/use-host-menu-actions'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { cn } from '@/shared/lib/utils'
import { translateHtml } from '@/shared/lib/html-translation'

interface HostActionsMenuProps {
  host: BaseHost
  onEdit: (host: BaseHost) => void
  onDuplicate: (host: BaseHost) => Promise<void>
  onDataChanged?: () => void
  canUpdate?: boolean
  canCreate?: boolean
  className?: string
}

const DeleteAlertDialog = ({ host, isOpen, onClose, onConfirm }: { host: BaseHost; isOpen: boolean; onClose: () => void; onConfirm: () => void }) => {
  const { t } = useTranslation()
  const dir = useDirDetection()

  return (
    <AlertDialog open={isOpen} onOpenChange={onClose}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('deleteHost.title')}</AlertDialogTitle>
          <AlertDialogDescription>
            <span dir={dir} dangerouslySetInnerHTML={{ __html: translateHtml(t, 'deleteHost.prompt', { name: host.remark ?? '' }) }} />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {t('delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export default function HostActionsMenu({ host, onEdit, onDuplicate, onDataChanged, canUpdate = true, canCreate = true, className }: HostActionsMenuProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const iconClass = cn('h-4 w-4', dir === 'rtl' ? 'ml-2' : 'mr-2')
  const { isDeleteDialogOpen, setDeleteDialogOpen, handleToggleStatus, handleDeleteClick, handleConfirmDelete } = useHostMenuActions({ host, canUpdate, onDataChanged })

  if (!canUpdate && !canCreate) return null

  return (
    <div className={cn(className)} onClick={e => e.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon">
            <MoreVertical className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={dir === 'rtl' ? 'start' : 'end'}>
          {canUpdate && (
            <>
              <DropdownMenuItem
                onSelect={e => {
                  e.stopPropagation()
                  onEdit(host)
                }}
              >
                <Pencil className={iconClass} />
                {t('edit')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={e => {
                  e.stopPropagation()
                  handleToggleStatus()
                }}
              >
                {host?.is_disabled ? <Power className={iconClass} /> : <PowerOff className={iconClass} />}
                {host?.is_disabled ? t('enable') : t('disable')}
              </DropdownMenuItem>
            </>
          )}
          {canCreate && (
            <DropdownMenuItem
              onSelect={e => {
                e.stopPropagation()
                onDuplicate(host)
              }}
            >
              <Copy className={iconClass} />
              {t('duplicate')}
            </DropdownMenuItem>
          )}
          {canUpdate && <DropdownMenuSeparator />}
          {canUpdate && (
            <DropdownMenuItem onSelect={handleDeleteClick} className="text-destructive">
              <Trash2 className={iconClass} />
              {t('delete')}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {canUpdate && <DeleteAlertDialog host={host} isOpen={isDeleteDialogOpen} onClose={() => setDeleteDialogOpen(false)} onConfirm={handleConfirmDelete} />}
    </div>
  )
}
