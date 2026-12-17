import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { type FieldErrors, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { refreshAdminRoleLists } from '../model/refresh-admin-role-lists'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { Cpu, Eye, FolderTree, KeyRound, Pencil, Shield, Sliders, Sparkles, type LucideIcon } from 'lucide-react'

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
import useDynamicErrorHandler from '@/shared/lib/use-dynamic-errors'
import { cn } from '@/shared/lib/utils'
import { useCreateRole, useGetAllGroups, useGetSubscriptionTemplatesSimple, useModifyRole } from '@/shared/api/generated'
import { PermissionCountBadge, PermissionEditor, RoleLimitFields, type RolePermissionFormMap } from '@/entities/admin-role'

import { adminRoleFormDefaultValues, adminRoleFormToPayload, type AdminRoleForm, type AdminRoleFormValues, type AdminRoleFormValuesInput } from '../model/admin-role-form'
import { AccessSection } from './role-access-section'
import { FeaturesSection, HwidPolicySection } from './role-policy-sections'

interface AdminRoleModalProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean) => void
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

function useRoleModalSave({ form, editingRole, editingRoleId, onOpenChange }: AdminRoleModalProps) {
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
      onOpenChange(false)
      form.reset(adminRoleFormDefaultValues)
    } catch (error) { handleError({ error, fields: ['name'], form, contextKey: 'adminRoles' }) }
  }
  return { onSubmit, isSaving: create.isPending || modify.isPending }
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

function AdminRoleDialogHeader({ mode }: { mode: keyof typeof dialogModes }) {
  const { t } = useTranslation()
  const { Icon, label, defaultValue } = dialogModes[mode]
  return <DialogHeader>
    <DialogTitle className="flex items-center gap-2">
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

function useAccessOptions(open: boolean) {
  const groups = useGetAllGroups({}, { query: { enabled: open } })
  const templates = useGetSubscriptionTemplatesSimple(undefined, { query: { enabled: open } })
  const groupsOptions = useMemo(() => (groups.data?.groups || []).map(group => ({ id: group.id, name: group.name || `#${group.id}` })), [groups.data?.groups])
  const templatesOptions = useMemo(() => (templates.data?.templates || []).map(tpl => ({ id: tpl.id, name: tpl.name || `#${tpl.id}` })), [templates.data?.templates])
  return { groupsOptions, templatesOptions, isLoading: groups.isLoading || templates.isLoading }
}

function RoleAccordion({ form, sections, access, readOnly }: {
  form: AdminRoleForm; sections: ReturnType<typeof useRoleModalSections>; access: ReturnType<typeof useAccessOptions>; readOnly: boolean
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
    <RoleSection id={SECTION_ACCESS} Icon={FolderTree} label={t('adminRoles.access', { defaultValue: 'Access' })} readOnly={readOnly}>
      <AccessSection form={form} {...access} />
    </RoleSection>
  </Accordion>
}

export default function AdminRoleModal(props: AdminRoleModalProps) {
  const { isDialogOpen, onOpenChange, form, editingRole, readOnly = false } = props
  const { t } = useTranslation()
  const sections = useRoleModalSections(props)
  const { onSubmit, isSaving } = useRoleModalSave(props)
  const access = useAccessOptions(isDialogOpen)
  return (
    <Dialog open={isDialogOpen} onOpenChange={onOpenChange}>
      <DialogContent className="h-auto w-full max-w-2xl" onOpenAutoFocus={e => e.preventDefault()}>
        <AdminRoleDialogHeader mode={readOnly ? 'viewer' : editingRole ? 'edit' : 'create'} />
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit, sections.onInvalidSubmit)} className="space-y-4">
            {readOnly && (
              <div className="bg-muted/40 text-muted-foreground rounded-md border border-dashed px-3 py-2 text-xs">
                {t('adminRoles.readOnlyHint', { defaultValue: 'This is a built-in role. You can review its configuration but cannot modify it.' })}
              </div>
            )}
            <div className="-mr-4 max-h-[80dvh] space-y-4 overflow-y-auto px-2 pr-4 sm:max-h-[75dvh]">
              <RoleNameField form={form} readOnly={readOnly} />
              <RoleAccordion form={form} sections={sections} access={access} readOnly={readOnly} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {readOnly ? t('close', { defaultValue: 'Close' }) : t('cancel')}
              </Button>
              {!readOnly && (
                <LoaderButton type="submit" isLoading={isSaving} loadingText={editingRole ? t('modifying') : t('creating')}>
                  {editingRole ? t('modify', { defaultValue: 'Modify' }) : t('create', { defaultValue: 'Create' })}
                </LoaderButton>
              )}
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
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
