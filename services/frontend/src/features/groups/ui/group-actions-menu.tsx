import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Button } from '@/shared/ui/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { MoreVertical, Pencil, Power, PowerOff, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { queryClient } from '@/shared/lib/query-client'
import { GroupResponse, useRemoveGroup } from '@/shared/api/generated'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import { translateHtml } from '@/shared/lib/html-translation'

interface GroupActionsMenuProps {
  group: GroupResponse
  onEdit: (group: GroupResponse) => void
  onToggleStatus: (group: GroupResponse) => Promise<void>
  canUpdate?: boolean
  canDelete?: boolean
  className?: string
}

const DeleteAlertDialog = ({ group, isOpen, onClose, onConfirm }: { group: GroupResponse; isOpen: boolean; onClose: () => void; onConfirm: () => void }) => {
  const { t } = useTranslation()
  const dir = useDirDetection()

  return (
    <AlertDialog open={isOpen} onOpenChange={onClose}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('group.deleteConfirmation')}</AlertDialogTitle>
          <AlertDialogDescription>
            <span dir={dir} dangerouslySetInnerHTML={{ __html: translateHtml(t, 'group.deleteConfirm', { name: group.name }) }} />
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

export default function GroupActionsMenu({ group, onEdit, onToggleStatus, canUpdate = true, canDelete = true, className }: GroupActionsMenuProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const [isDeleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const removeGroupMutation = useRemoveGroup()

  const handleDeleteClick = (event: Event) => {
    event.stopPropagation()
    setDeleteDialogOpen(true)
  }

  const handleConfirmDelete = async () => {
    if (!canDelete) return
    try {
      await removeGroupMutation.mutateAsync({ groupId: group.id })
      reportDeletion(t, group.name, true)
      setDeleteDialogOpen(false)
      void queryClient.invalidateQueries({ queryKey: ['/api/groups'] })
    } catch {
      reportDeletion(t, group.name, false)
    }
  }

  if (!canUpdate && !canDelete) return null

  return (
    <>
      <div className={className} onClick={e => e.stopPropagation()}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="h-7 w-7 sm:h-8 sm:w-8"
              aria-label={t('groupCatalog.actions', { name: group.name })}>
              <MoreVertical aria-hidden="true" className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align={dir === 'rtl' ? 'start' : 'end'}>
            {canUpdate && (
              <>
                <DropdownMenuItem
                  onSelect={e => {
                    e.stopPropagation()
                    onEdit(group)
                  }}
                >
                  <Pencil className={cn('h-4 w-4 shrink-0', dir === 'rtl' ? 'ml-2' : 'mr-2')} />
                  <span className="min-w-0 truncate">{t('edit')}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={e => {
                    e.stopPropagation()
                    onToggleStatus(group)
                  }}
                >
                  {group.is_disabled ? <Power className={cn('h-4 w-4 shrink-0', dir === 'rtl' ? 'ml-2' : 'mr-2')} /> : <PowerOff className={cn('h-4 w-4 shrink-0', dir === 'rtl' ? 'ml-2' : 'mr-2')} />}
                  <span className="min-w-0 truncate">{group.is_disabled ? t('enable') : t('disable')}</span>
                </DropdownMenuItem>
              </>
            )}
            {canUpdate && canDelete && <DropdownMenuSeparator />}
            {canDelete && (
              <DropdownMenuItem onSelect={handleDeleteClick} className="text-destructive">
                <Trash2 className={cn('h-4 w-4 shrink-0', dir === 'rtl' ? 'ml-2' : 'mr-2')} />
                <span className="min-w-0 truncate">{t('delete')}</span>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {canDelete && <DeleteAlertDialog group={group} isOpen={isDeleteDialogOpen} onClose={() => setDeleteDialogOpen(false)} onConfirm={handleConfirmDelete} />}
    </>
  )
}


function reportDeletion(t: ReturnType<typeof useTranslation>['t'], name: string, success: boolean) {
  const description = success
    ? t('group.deleteSuccess', { name, defaultValue: 'Group "{name}" has been deleted successfully' })
    : t('group.deleteFailed', { name, defaultValue: 'Failed to delete group "{name}"' })
  if (success) toast.success(t('success', { defaultValue: 'Success' }), { description })
  else toast.error(t('error', { defaultValue: 'Error' }), { description })
}
