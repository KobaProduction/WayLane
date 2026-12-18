import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { type FieldErrors, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { useRoleAccessOptions } from '../model/use-role-access-options'
import { refreshAdminRoleLists } from '../model/refresh-admin-role-lists'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { Cpu, Eye, FolderTree, KeyRound, Pencil, Shield, Sliders, Sparkles, type LucideIcon } from 'lucide-react'

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { useDraftExit } from '@/shared/lib/use-draft-exit'
import { useGuardedFormSubmit } from '@/shared/lib/use-guarded-form-submit'
import { DraftExitConfirmation } from '@/shared/ui/draft-exit-confirmation'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
import useDynamicErrorHandler from '@/shared/lib/use-dynamic-errors'
import { cn } from '@/shared/lib/utils'
import { useCreateRole, useModifyRole } from '@/shared/api/generated'
import { PermissionCountBadge, PermissionEditor, RoleLimitFields, type RolePermissionFormMap } from '@/entities/admin-role'

import { adminRoleFormToPayload, type AdminRoleForm, type AdminRoleFormValues, type AdminRoleFormValuesInput } from '../model/admin-role-form'
import { AccessSection } from './role-access-section'
import { FeaturesSection, HwidPolicySection } from './role-policy-sections'

interface AdminRoleModalProps {
  isDialogOpen: boolean
  onSaved: () => void
  restoreFocus: () => void
  form: AdminRoleForm
  editingRole: boolean
  editingRoleId?: number | null
  readOnly?: boolean
}

const SECTION_PERMISSIONS = 'permissions'
const SECTION_LIMITS = 'limits'
const SECTION_HWID = 'hwid'
const SECTION_FEATURES = 'features'
const SECTION_ACCESS = 'access'

const sectionIds = [SECTION_LIMITS, SECTION_HWID, SECTION_FEATURES, SECTION_ACCESS, SECTION_PERMISSIONS]
const dialogModes = {
  viewer: { Icon: Eye, label: 'adminRoles.viewRole', defaultValue: 'View role' },
  edit: { Icon: Pencil, label: 'adminRoles.editRole', defaultValue: 'Edit role' },
  create: { Icon: Shield, label: 'adminRoles.createRole', defaultValue: 'Create role' },
} as const

function useRoleModalSections({ isDialogOpen, form }: AdminRoleModalProps) {
  const { t } = useTranslation()
  const [openSection, setOpenSection] = useState<string | undefined>(SECTION_PERMISSIONS)
  useEffect(() => {
    if (isDialogOpen) return
    form.clearErrors()
    setOpenSection(SECTION_PERMISSIONS)
  }, [isDialogOpen, form])
  const onInvalidSubmit = (errors: FieldErrors<AdminRoleFormValuesInput>) => {
    const path = firstErrorPath(errors)
    const section = sectionIds.find(id => path?.startsWith(id + '.'))
    if (section) setOpenSection(section)
    toast.error(path
      ? t('validation.invalidField', { field: path, defaultValue: `Invalid value for ${path}` })
      : t('validation.formInvalid', { defaultValue: 'Form is invalid. Please check all fields.' }))
  }
  return { openSection, onInvalidSubmit, toggle: (value: string) => setOpenSection(prev => prev === value ? undefined : value) }
}

function useRoleModalSave({ form, editingRole, editingRoleId, onSaved }: AdminRoleModalProps) {
  const { t } = useTranslation()
  const handleError = useDynamicErrorHandler()
  const cache = useQueryClient()
  const create = useCreateRole()
  const modify = useModifyRole()
  const roleId = editingRole ? editingRoleId : null
  const onSubmit = async (values: AdminRoleFormValues) => {
    try {
      await persistRole(adminRoleFormToPayload(values), roleId, create, modify, t)
      await refreshAdminRoleLists(cache)
      onSaved()
    } catch (error) { handleError({ error, fields: ['name'], form, contextKey: 'adminRoles' }) }
  }
  return onSubmit
}

async function persistRole(
  payload: ReturnType<typeof adminRoleFormToPayload>, roleId: number | null | undefined,
  create: ReturnType<typeof useCreateRole>, modify: ReturnType<typeof useModifyRole>, t: ReturnType<typeof useTranslation>['t'],
) {
  if (roleId != null) {
    await modify.mutateAsync({ roleId, data: payload })
    toast.success(t('adminRoles.editSuccess', { name: payload.name, defaultValue: 'Role «{{name}}» has been updated successfully' }))
  } else {
    await create.mutateAsync({ data: payload })
    toast.success(t('adminRoles.createSuccess', { name: payload.name, defaultValue: 'Role «{{name}}» has been created successfully' }))
  }
}

function AdminRoleDialogHeader({ mode, heading }: { mode: keyof typeof dialogModes; heading: Ref<HTMLHeadingElement> }) {
  const { t } = useTranslation()
  const { Icon, label, defaultValue } = dialogModes[mode]
  return <DialogHeader className="shrink-0">
    <DialogTitle tabIndex={-1} ref={heading} className="flex items-center gap-2">
      <Icon className="h-5 w-5" />
      <span>{t(label, { defaultValue })}</span>
    </DialogTitle>
    <DialogDescription className="sr-only">
      {t('adminRoles.modalDescription', { defaultValue: 'Configure permissions, limits, features and access for this role.' })}
    </DialogDescription>
  </DialogHeader>
}

function RoleNameField({ form, readOnly }: { form: AdminRoleForm; readOnly: boolean }) {
  const { t } = useTranslation()
  return <fieldset disabled={readOnly} className="disabled:opacity-100">
    <FormField control={form.control} name="name" render={({ field }) => (
      <FormItem>
        <FormLabel>{t('name', { defaultValue: 'Name' })}</FormLabel>
        <FormControl>
          <Input placeholder="operator-custom" autoComplete="off" isError={!!form.formState.errors.name} {...field} value={field.value ?? ''} />
        </FormControl>
        <FormMessage />
      </FormItem>
    )} />
  </fieldset>
}

interface RoleSectionProps {
  id: string
  Icon: LucideIcon
  label: string
  readOnly: boolean
  badge?: ReactNode
  children: ReactNode
}

function RoleSection({ id, Icon, label, readOnly, badge, children }: RoleSectionProps) {
  return <AccordionItem className="rounded-sm border px-4 **:data-[state=closed]:no-underline **:data-[state=open]:no-underline" value={id}>
    <AccordionTrigger>
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4" />
        <span>{label}</span>
        {badge}
      </div>
    </AccordionTrigger>
    <AccordionContent className="px-1 pt-1">
      <fieldset disabled={readOnly} className={cn('disabled:opacity-100', readOnly && 'pointer-events-none')}>{children}</fieldset>
    </AccordionContent>
  </AccordionItem>
}

function RoleAccordion({ form, sections, access, readOnly }: {
  form: AdminRoleForm; sections: ReturnType<typeof useRoleModalSections>; access: ReturnType<typeof useRoleAccessOptions>; readOnly: boolean
}) {
  const { t } = useTranslation()
  const permissions = useWatch({ control: form.control, name: 'permissions' }) as RolePermissionFormMap | undefined
  return <Accordion type="single" collapsible value={sections.openSection} onValueChange={sections.toggle} className="mt-0! mb-2 flex w-full flex-col gap-y-4">
    <RoleSection id={SECTION_PERMISSIONS} Icon={KeyRound} label={t('adminRoles.permissions', { defaultValue: 'Permissions' })}
      readOnly={readOnly} badge={<PermissionCountBadge permissions={permissions} />}>
      <PermissionEditor permissions={permissions} onPermissionsChange={next => form.setValue('permissions', next, { shouldDirty: true })} />
    </RoleSection>
    <RoleSection id={SECTION_LIMITS} Icon={Sliders} label={t('adminRoles.limits', { defaultValue: 'Limits' })} readOnly={readOnly}>
      <div className="space-y-3">
        <p className="text-muted-foreground text-xs">{t('adminRoles.limitsHint', { defaultValue: 'Leave empty to inherit defaults. Set to 0 to disable.' })}</p>
        <RoleLimitFields control={form.control} path={key => `limits.${key}` as const} inherit />
      </div>
    </RoleSection>
    <RoleSection id={SECTION_HWID} Icon={Cpu} label={t('adminRoles.hwidPolicy', { defaultValue: 'HWID policy' })} readOnly={readOnly}>
      <HwidPolicySection form={form} />
    </RoleSection>
    <RoleSection id={SECTION_FEATURES} Icon={Sparkles} label={t('adminRoles.features', { defaultValue: 'Features' })} readOnly={readOnly}>
      <FeaturesSection form={form} />
    </RoleSection>
    <RoleSection id={SECTION_ACCESS} Icon={FolderTree} label={t('adminRoles.access', { defaultValue: 'Access' })} readOnly={false}>
      <AccessSection form={form} readOnly={readOnly} {...access} />
    </RoleSection>
  </Accordion>
}

export default function AdminRoleModal(props: AdminRoleModalProps) {
  const { isDialogOpen, onSaved, form, editingRole, readOnly = false } = props
  const { t } = useTranslation()
  const sections = useRoleModalSections(props)
  const heading = useRef<HTMLHeadingElement>(null)
  const save = useRoleModalSave(props)
  const { isPending: busy, isSaving, onSubmit } = useGuardedFormSubmit(form, save, sections.onInvalidSubmit)
  const exit = useDraftExit({ open: isDialogOpen, dirty: !readOnly && form.formState.isDirty, busy, isSaving, finishClose: onSaved })
  const access = useRoleAccessOptions(isDialogOpen)
  return <>
    <Dialog open={isDialogOpen} onOpenChange={open => { if (!open) exit.requestClose() }}>
      <DialogContent className="flex max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-2xl flex-col overflow-hidden" showCloseButton={!busy}
        onOpenAutoFocus={event => {
          event.preventDefault()
          if (readOnly) heading.current?.focus()
          else form.setFocus('name')
        }}
        onCloseAutoFocus={event => { event.preventDefault(); props.restoreFocus() }}>
        <AdminRoleDialogHeader heading={heading} mode={readOnly ? 'viewer' : editingRole ? 'edit' : 'create'} />
        <Form {...form}>
          <form onSubmit={readOnly ? event => event.preventDefault() : onSubmit} className="flex min-h-0 flex-col gap-4">
            {readOnly && (
              <div className="bg-muted/40 text-muted-foreground rounded-md border border-dashed px-3 py-2 text-xs">
                {t('adminRoles.readOnlyHint', { defaultValue: 'This is a built-in role. You can review its configuration but cannot modify it.' })}
              </div>
            )}
            <fieldset disabled={busy} className="-me-3 min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto px-2 pe-3">
              <RoleNameField form={form} readOnly={readOnly} />
              <RoleAccordion form={form} sections={sections} access={access} readOnly={readOnly} />
            </fieldset>
            <div className="flex shrink-0 justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={exit.requestClose} disabled={busy}>
                {readOnly ? t('close', { defaultValue: 'Close' }) : t('cancel')}
              </Button>
              {!readOnly && (
                <LoaderButton type="submit" isLoading={busy} loadingText={editingRole ? t('modifying') : t('creating')}>
                  {editingRole ? t('modify', { defaultValue: 'Modify' }) : t('create', { defaultValue: 'Create' })}
                </LoaderButton>
              )}
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
    <DraftExitConfirmation exit={exit} copy={{
      discardTitle: t('adminRoles.leave.discardTitle'),
      discardDescription: t('adminRoles.leave.discardDescription'),
      savingTitle: t('adminRoles.leave.savingTitle'),
      savingDescription: t('adminRoles.leave.savingDescription'),
    }} />
  </>
}

function firstErrorPath(errors: FieldErrors<AdminRoleFormValuesInput>, prefix = ''): string | null {
  for (const [key, value] of Object.entries(errors)) {
    if (!value) continue
    const path = prefix ? `${prefix}.${key}` : key
    if ('message' in value || 'type' in value) return path
    if (typeof value === 'object') {
      const nestedPath = firstErrorPath(value as FieldErrors<AdminRoleFormValuesInput>, path)
      if (nestedPath) return nestedPath
    }
  }
  return null
}
