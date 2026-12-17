import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Button } from '@/shared/ui/button'
import { Copy, EllipsisVertical, Pen, Trash2 } from 'lucide-react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { cn } from '@/shared/lib/utils'
import { toast } from 'sonner'
import { createClientTemplate, useRemoveClientTemplate, ClientTemplateResponse } from '@/shared/api/generated'
import { queryClient } from '@/shared/lib/query-client'
import { translateHtml } from '@/shared/lib/html-translation'

interface ClientTemplateActionsMenuProps {
  template: ClientTemplateResponse
  onEdit: (template: ClientTemplateResponse) => void
  canCreate?: boolean
  canUpdate?: boolean
  canDelete?: boolean
  className?: string
}

const DeleteAlertDialog = ({ template, isOpen, onClose, onConfirm }: { template: ClientTemplateResponse; isOpen: boolean; onClose: () => void; onConfirm: () => void }) => {
  const { t } = useTranslation()
  const dir = useDirDetection()

  return (
    <AlertDialog open={isOpen} onOpenChange={onClose}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('clientTemplates.deleteTitle', { defaultValue: 'Delete Client Template' })}</AlertDialogTitle>
          <AlertDialogDescription>
            <span
              dir={dir}
              dangerouslySetInnerHTML={{
                __html: translateHtml(t, 'clientTemplates.deletePrompt', {
                  name: template.name,
                  defaultValue: `Are you sure you want to delete <b>{{name}}</b>? This action cannot be undone.`,
                }),
              }}
            />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {t('remove')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

type Translate = ReturnType<typeof useTranslation>['t']
type MenuAction = 'delete' | 'duplicate'

const messages = {
  delete: {
    success: ['clientTemplates.deleteSuccess', 'Template "{{name}}" has been deleted successfully'],
    error: ['clientTemplates.deleteFailed', 'Failed to delete template "{{name}}"'],
  },
  duplicate: {
    success: ['clientTemplates.duplicateSuccess', 'Template "{{name}}" has been duplicated successfully'],
    error: ['clientTemplates.duplicateFailed', 'Failed to duplicate template "{{name}}"'],
  },
} as const

function report(t: Translate, name: string, action: MenuAction, result: 'success' | 'error') {
  const [key, defaultValue] = messages[action][result]
  toast[result](t(result, { defaultValue: result === 'success' ? 'Success' : 'Error' }), {
    description: t(key, { name, defaultValue }),
  })
}

function duplicatePayload(template: ClientTemplateResponse) {
  return {
    name: `${template.name} (copy)`,
    template_type: template.template_type,
    content: template.content,
    is_default: false,
  }
}

const invalidateCatalog = () => queryClient.invalidateQueries({ queryKey: ['/api/client_templates'] })

function useTemplateActions({ template, canCreate, canDelete }: ClientTemplateActionsMenuProps) {
  const { t } = useTranslation()
  const deleteTemplate = useRemoveClientTemplate().mutateAsync
  const [isOpen, setOpen] = useState(false)
  const onClose = () => setOpen(false)
  const onRequestDelete = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    if (canDelete) setOpen(true)
  }
  const run = (action: MenuAction, operation: () => Promise<unknown>, onSuccess?: () => void) =>
    performTemplateAction({ t, name: template.name, action, operation, onSuccess })
  return {
    isOpen,
    onClose,
    onRequestDelete,
    onDelete: () => canDelete && run('delete', () => deleteTemplate({ templateId: template.id }), onClose),
    onDuplicate: () => canCreate && run('duplicate', () => createClientTemplate(duplicatePayload(template))),
  }
}

async function performTemplateAction(params: {
  t: Translate
  name: string
  action: MenuAction
  operation: () => Promise<unknown>
  onSuccess?: () => void
}) {
  const { t, name, action, operation, onSuccess } = params
  try {
    await operation()
    report(t, name, action, 'success')
    onSuccess?.()
    void invalidateCatalog()
  } catch {
    report(t, name, action, 'error')
  }
}

type MenuItemsProps = ClientTemplateActionsMenuProps & {
  onRequestDelete: (event: Event) => void
  onDuplicate: () => void
}

function MenuItems({ template, onEdit, canCreate, canUpdate, canDelete, onRequestDelete, onDuplicate }: MenuItemsProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()

  return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon">
            <EllipsisVertical />
            <span className="sr-only">Template Actions</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={dir === 'rtl' ? 'end' : 'start'}>
          {canUpdate && (
            <DropdownMenuItem
              onSelect={e => {
                e.stopPropagation()
                onEdit(template)
              }}
            >
              <Pen className="h-4 w-4" />
              <span>{t('edit')}</span>
            </DropdownMenuItem>
          )}
          {!template.is_system && (canCreate || canDelete) && (
            <>
              {canCreate && (
                <DropdownMenuItem
                  dir={dir}
                  onSelect={e => {
                    e.stopPropagation()
                    onDuplicate()
                  }}
                >
                  <Copy className="h-4 w-4" />
                  <span>{t('duplicate')}</span>
                </DropdownMenuItem>
              )}
              {(canUpdate || canCreate) && canDelete && <DropdownMenuSeparator />}
              {canDelete && (
                <DropdownMenuItem
                  dir={dir}
                  className="!text-red-500"
                  onSelect={e => {
                    e.stopPropagation()
                    onRequestDelete(e)
                  }}
                >
                  <Trash2 className="h-4 w-4 text-red-500" />
                  <span>{t('delete')}</span>
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
  )
}

export default function ClientTemplateActionsMenu(props: ClientTemplateActionsMenuProps) {
  const { template, className, canCreate = true, canUpdate = true, canDelete = true } = props
  const permissions = { canCreate, canUpdate, canDelete }
  const actions = useTemplateActions({ ...props, ...permissions })
  if (!canUpdate && (template.is_system || (!canCreate && !canDelete))) return null
  return (
    <div className={cn(className)} onClick={e => e.stopPropagation()}>
      <MenuItems {...props} {...permissions} onRequestDelete={actions.onRequestDelete} onDuplicate={actions.onDuplicate} />
      {canDelete && (
        <DeleteAlertDialog template={template} isOpen={actions.isOpen} onClose={actions.onClose} onConfirm={actions.onDelete} />
      )}
    </div>
  )
}
