import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Button } from '@/shared/ui/button'
import { Copy, EllipsisVertical, Pen, Power, PowerOff, Trash2 } from 'lucide-react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { cn } from '@/shared/lib/utils'
import { toast } from 'sonner'
import { createSubscriptionTemplate, useRemoveSubscriptionTemplate, SubscriptionTemplateCreate, SubscriptionTemplateResponse } from '@/shared/api/generated'
import { queryClient } from '@/shared/lib/query-client'
import { translateHtml } from '@/shared/lib/html-translation'

interface SubscriptionTemplateActionsMenuProps {
  template: SubscriptionTemplateResponse
  onEdit: (template: SubscriptionTemplateResponse) => void
  onToggleStatus: (template: SubscriptionTemplateResponse) => void
  canCreate?: boolean
  canUpdate?: boolean
  canDelete?: boolean
  className?: string
}

const DeleteAlertDialog = ({ subscriptionTemplate, isOpen, onClose, onConfirm }: { subscriptionTemplate: SubscriptionTemplateResponse; isOpen: boolean; onClose: () => void; onConfirm: () => void }) => {
  const { t } = useTranslation()
  const dir = useDirDetection()

  return (
    <AlertDialog open={isOpen} onOpenChange={onClose}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('templates.deleteSubscriptionTemplateTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            <span dir={dir} dangerouslySetInnerHTML={{ __html: translateHtml(t, 'templates.deleteSubscriptionTemplatePrompt', { name: subscriptionTemplate.name }) }} />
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
    success: ['templates.deleteSuccess', 'Template «{name}» has been deleted successfully'],
    error: ['templates.deleteFailed', 'Failed to delete template «{name}»'],
  },
  duplicate: {
    success: ['templates.duplicateSuccess', 'Template «{name}» has been duplicated successfully'],
    error: ['templates.duplicateFailed', 'Failed to duplicate template «{name}»'],
  },
} as const

function report(t: Translate, name: SubscriptionTemplateResponse['name'], action: MenuAction, result: 'success' | 'error') {
  const [key, defaultValue] = messages[action][result]
  toast[result](t(result, { defaultValue: result === 'success' ? 'Success' : 'Error' }), {
    description: t(key, { name, defaultValue }),
  })
}

function duplicatePayload(template: SubscriptionTemplateResponse): SubscriptionTemplateCreate {
  return { ...template, name: `${template.name} (copy)` }
}

const invalidateCatalog = () => queryClient.invalidateQueries({ queryKey: ['/api/subscription_templates'] })

function useTemplateActions({ template, canCreate, canDelete }: SubscriptionTemplateActionsMenuProps) {
  const { t } = useTranslation()
  const deleteTemplate = useRemoveSubscriptionTemplate().mutateAsync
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
    onDuplicate: () => canCreate && run('duplicate', () => createSubscriptionTemplate(duplicatePayload(template))),
  }
}

async function performTemplateAction(params: {
  t: Translate
  name: SubscriptionTemplateResponse['name']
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

type MenuItemsProps = SubscriptionTemplateActionsMenuProps & {
  onRequestDelete: (event: Event) => void
  onDuplicate: () => void
}

function MenuItems({ template, onEdit, onToggleStatus, canCreate, canUpdate, canDelete, onRequestDelete, onDuplicate }: MenuItemsProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()

  return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="template-dropdown-menu">
            <EllipsisVertical />
            <span className="sr-only">Template Actions</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={dir === 'rtl' ? 'end' : 'start'} className="template-dropdown-menu">
          {canUpdate && (
            <>
              <DropdownMenuItem
                onSelect={e => {
                  e.stopPropagation()
                  onEdit(template)
                }}
              >
                <Pen className="h-4 w-4" />
                <span>{t('edit')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={e => {
                  e.stopPropagation()
                  onToggleStatus(template)
                }}
              >
                {template.is_disabled ? <Power className="h-4 w-4" /> : <PowerOff className="h-4 w-4" />}
                {template.is_disabled ? t('enable') : t('disable')}
              </DropdownMenuItem>
            </>
          )}
          {canCreate && (
            <DropdownMenuItem
              dir={dir}
              className="template-dropdown-menu flex items-center"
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
              className="template-dropdown-menu flex items-center !text-red-500"
              onSelect={e => {
                e.stopPropagation()
                onRequestDelete(e)
              }}
            >
              <Trash2 className="h-4 w-4 text-red-500" />
              <span>{t('delete')}</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
  )
}

export default function SubscriptionTemplateActionsMenu(props: SubscriptionTemplateActionsMenuProps) {
  const { template, className, canCreate = true, canUpdate = true, canDelete = true } = props
  const permissions = { canCreate, canUpdate, canDelete }
  const actions = useTemplateActions({ ...props, ...permissions })
  if (!canCreate && !canUpdate && !canDelete) return null
  return (
    <div className={cn(className)} onClick={e => e.stopPropagation()}>
      <MenuItems {...props} {...permissions} onRequestDelete={actions.onRequestDelete} onDuplicate={actions.onDuplicate} />
      {canDelete && (
        <DeleteAlertDialog subscriptionTemplate={template} isOpen={actions.isOpen} onClose={actions.onClose} onConfirm={actions.onDelete} />
      )}
    </div>
  )
}
