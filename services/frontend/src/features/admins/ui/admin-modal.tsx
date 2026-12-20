import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form } from '@/shared/ui/form'
import { LoaderButton } from '@/shared/ui/loader-button'
import { isOwner, useAdmin, type AdminDetails } from '@/entities/administrator'
import { RoleLimitFields } from '@/entities/admin-role'
import { Pencil, Sliders, UserCog } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { AdminModalProps } from '../model/admin-modal-types'
import { useAdminModalPasskeys } from '../model/use-admin-modal-passkeys'
import { useAdminModalSave } from '../model/use-admin-modal-save'
import { AdminModalFields, useAdminModalRoleOptions } from './admin-modal-fields'
import { AdminModalPasskeys } from './admin-modal-passkeys'
import { AdminNotificationsSection } from './admin-notifications-section'
import { AdminSubscriptionDialog } from './admin-subscription-dialog'
import { AdminProfileSection } from './admin-profile-section'

function AdminPermissionOverrides({ form }: Pick<AdminModalProps, 'form'>) {
  const { t } = useTranslation()
  const overrides = useWatch({ control: form.control, name: 'permission_overrides' })
  const permissionOverridesCount = useMemo(
    () => Object.values(overrides || {}).filter(value => value !== null && value !== undefined && value !== '').length,
    [overrides],
  )
  return (
    <AccordionItem className="rounded-md border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="overrides">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4" />
          <span>{t('admins.permissionOverrides', { defaultValue: 'Permission overrides' })}</span>
          <span className="text-muted-foreground text-xs">{permissionOverridesCount}/9</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-1 pt-1">
        <p className="text-muted-foreground mb-3 text-xs">
          {t('admins.permissionOverridesHint', { defaultValue: 'Leave empty to inherit limits from the selected role. Set to 0 to disable.' })}
        </p>
        <RoleLimitFields control={form.control} path={key => `permission_overrides.${key}` as const} />
      </AccordionContent>
    </AccordionItem>
  )
}

export default function AdminModal(props: AdminModalProps) {
  const { isDialogOpen, onOpenChange, editingAdmin, form } = props
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const current = admin as unknown as AdminDetails | null
  const roles = useAdminModalRoleOptions()
  const passkeys = useAdminModalPasskeys(props, current)
  const { onSubmit, isSaving } = useAdminModalSave(props, current)
  const [openSection, setOpenSection] = useState<string>()
  useEffect(() => { if (!isDialogOpen) setOpenSection(undefined) }, [isDialogOpen])

  const handleClose = (open: boolean) => {
    if (!open) form.reset()
    onOpenChange(open)
  }

  return (
    <Dialog open={isDialogOpen} onOpenChange={handleClose}>
      <DialogContent className="max-h-[calc(100dvh-1rem)] h-auto max-w-[calc(100vw-1rem)] overflow-hidden p-4 sm:max-w-160 sm:p-6" onOpenAutoFocus={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {editingAdmin ? <Pencil className="h-5 w-5" /> : <UserCog className="h-5 w-5" />}
            <span>{editingAdmin ? t('admins.editAdmin') : t('admins.createAdmin')}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">{t('admins.description', { defaultValue: 'Configure admin account settings.' })}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" autoComplete="off">
            <div className="-mr-4 max-h-[75dvh] space-y-4 overflow-y-auto px-2 pr-4 sm:max-h-[70dvh]">
              <AdminModalFields form={form} editingAdmin={editingAdmin} roles={roles} />
              {props.editingAdminId && (isOwner(admin) || admin?.id === props.editingAdminId) &&
                <AdminSubscriptionDialog adminId={props.editingAdminId} username={form.getValues('username')} compact />}
              <Accordion type="single" collapsible value={openSection} className="!mt-0 flex w-full flex-col gap-y-3"
                onValueChange={value => setOpenSection(prev => prev === value ? undefined : value)}>
                {passkeys.canManagePasskeys && <AdminModalPasskeys model={passkeys} />}
                <AdminProfileSection form={form} />
                <AdminNotificationsSection form={form} />
                <AdminPermissionOverrides form={form} />
              </Accordion>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <LoaderButton type="submit" isLoading={isSaving} loadingText={editingAdmin ? t('modifying') : t('creating')}>
                {editingAdmin ? t('modify') : t('create')}
              </LoaderButton>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
