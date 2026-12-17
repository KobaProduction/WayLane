import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { toast } from 'sonner'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { removeAdminFromAdminsCache, getAdminStatus, upsertAdminInAdminsCache, useAdmin, hasPermission, type AdminDetails } from '@/entities/administrator'
import { roleLimitsFromApi } from '@/entities/admin-role'
import useDynamicErrorHandler from '@/shared/lib/use-dynamic-errors'
import { type AdminRolesSimpleResponse, useGetRolesSimple, useModifyAdminById, useRemoveAdminById, useResetAdminUsageById } from '@/shared/api/generated'
import { adminFormDefaultValues, adminFormSchema, adminNotifications, type AdminFormValuesInput } from './admin-form'

type AdminForm = UseFormReturn<AdminFormValuesInput>
type AdminEditorState = {
  form: AdminForm
  editingAdmin: Partial<AdminDetails> | null
  setEditingAdmin: (admin: Partial<AdminDetails> | null) => void
  setIsDialogOpen: (open: boolean) => void
}
type AdminPermissions = { canCreateAdmins: boolean; canUpdateAdmins: boolean }

function adminIdOrToast(admin: AdminDetails, t: TFunction) {
  if (admin.id != null) return admin.id
  toast.error(t('error', { defaultValue: 'Error' }), {
    description: t('admins.missingId', {
      name: admin.username, defaultValue: 'Admin "{name}" is missing an id in the current response.',
    }),
  })
  return null
}

function adminRoleId(admin: AdminDetails, roles: AdminRolesSimpleResponse | undefined) {
  const name = admin.role?.name
  if (admin.role?.is_owner || name === 'owner') return 1
  if (admin.role?.id != null) return admin.role.id
  return roles?.roles.find(role => role.name === name)?.id ?? (name === 'administrator' ? 2 : 3)
}

function formValuesForAdmin(admin: AdminDetails, roleId: number): AdminFormValuesInput {
  return {
    username: admin.username,
    role_id: roleId,
    status: getAdminStatus(admin) === 'disabled' ? 'disabled' : 'active',
    data_limit: admin.data_limit ?? null,
    is_disabled: admin.status === 'disabled' || admin.is_disabled || undefined,
    sub_template: admin.sub_template || '',
    support_url: admin.support_url || '',
    profile_title: admin.profile_title || '',
    sub_domain: admin.sub_domain || '',
    custom_variables: admin.custom_variables || [],
    note: admin.note || '',
    password: undefined,
    permission_overrides: roleLimitsFromApi(admin.permission_overrides),
    notification_enable: admin.notification_enable || adminNotifications(false),
  }
}

function useAdminEditorActions(state: AdminEditorState, permissions: AdminPermissions) {
  const { form, setEditingAdmin, setIsDialogOpen } = state
  const { canCreateAdmins, canUpdateAdmins } = permissions
  const { data: roles } = useGetRolesSimple({ query: { enabled: canUpdateAdmins } })
  const handleCreateAdmin = useCallback(() => {
    if (!canCreateAdmins) return
    setEditingAdmin(null)
    form.reset(adminFormDefaultValues)
    setIsDialogOpen(true)
  }, [canCreateAdmins, form, setEditingAdmin, setIsDialogOpen])

  return {
    handleCreateAdmin,
    handleEdit: editAdminHandler(state, canUpdateAdmins, roles),
    handleDialogChange: changeAdminDialog(state, permissions),
  }
}

function editAdminHandler(state: AdminEditorState, canUpdateAdmins: boolean, roles: AdminRolesSimpleResponse | undefined) {
  return (admin: AdminDetails) => {
    if (!canUpdateAdmins) return
    state.setEditingAdmin(admin)
    state.form.reset(formValuesForAdmin(admin, adminRoleId(admin, roles)))
    state.setIsDialogOpen(true)
  }
}

function changeAdminDialog(state: AdminEditorState, { canCreateAdmins, canUpdateAdmins }: AdminPermissions) {
  return (open: boolean) => {
    if (open && state.editingAdmin && !canUpdateAdmins) return
    if (open && !state.editingAdmin && !canCreateAdmins) return
    if (!open) {
      state.setEditingAdmin(null)
      state.form.reset(adminFormDefaultValues)
    }
    state.setIsDialogOpen(open)
  }
}

type AdminCache = ReturnType<typeof useQueryClient>

function deleteAdminHandler(
  t: TFunction, cache: AdminCache, request: ReturnType<typeof useRemoveAdminById>['mutateAsync'],
  onError: (error: unknown) => void,
) {
  return async (admin: AdminDetails) => {
    const adminId = adminIdOrToast(admin, t)
    if (adminId == null) return
    try {
      await request({ adminId })
      toast.success(t('success', { defaultValue: 'Success' }), {
        description: t('admins.deleteSuccess', { name: admin.username, defaultValue: 'Admin «{{name}}» has been deleted successfully' }),
      })
      removeAdminFromAdminsCache(cache, adminId)
    } catch (error) { onError(error) }
  }
}

function adminStatusPayload(admin: AdminDetails, disabled: boolean) {
  return {
    status: disabled ? 'active' as const : 'disabled' as const,
    sub_template: admin.sub_template,
    support_url: admin.support_url,
    profile_title: admin.profile_title,
    sub_domain: admin.sub_domain,
    custom_variables: admin.custom_variables || [],
    note: admin.note,
  }
}

function reportAdminStatusError(error: any, admin: AdminDetails, disabled: boolean, t: TFunction) {
  const status = error?.status ?? error?.response?.status
  const backend = error?.data?.detail ?? error?.response?._data?.detail ?? error?.response?.data?.detail
  const fallback = t(disabled ? 'admins.enableFailed' : 'admins.disableFailed', {
    name: admin.username, defaultValue: `Failed to ${disabled ? 'enable' : 'disable'} admin "{name}"`,
  })
  toast.error(t('error', { defaultValue: 'Error' }), {
    description: status === 403 && typeof backend === 'string' && backend.trim().length > 0 ? backend : fallback,
  })
}

function toggleAdminStatusHandler(t: TFunction, cache: AdminCache, request: ReturnType<typeof useModifyAdminById>['mutateAsync']) {
  return async (admin: AdminDetails) => {
    const adminId = adminIdOrToast(admin, t)
    if (adminId == null) return
    const disabled = getAdminStatus(admin) === 'disabled'
    try {
      const updated = await request({ adminId, data: adminStatusPayload(admin, disabled) })
      upsertAdminInAdminsCache(cache, updated, { allowInsert: true })
      toast.success(t('success', { defaultValue: 'Success' }), {
        description: t(disabled ? 'admins.enableSuccess' : 'admins.disableSuccess', {
          name: admin.username, defaultValue: `Admin "{name}" has been ${disabled ? 'enabled' : 'disabled'} successfully`,
        }),
      })
    } catch (error) { reportAdminStatusError(error, admin, disabled, t) }
  }
}

function resetAdminUsageHandler(t: TFunction, cache: AdminCache, request: ReturnType<typeof useResetAdminUsageById>['mutateAsync']) {
  return async (admin: AdminDetails) => {
    const adminId = adminIdOrToast(admin, t)
    if (adminId == null) return
    try {
      const updated = await request({ adminId })
      upsertAdminInAdminsCache(cache, updated, { allowInsert: true })
      toast.success(t('success', { defaultValue: 'Success' }), {
        description: t('admins.resetUsageSuccess', { name: admin.username, defaultValue: 'Admin "{name}" user usage has been reset successfully' }),
      })
    } catch {
      toast.error(t('error', { defaultValue: 'Error' }), {
        description: t('admins.resetUsageFailed', { name: admin.username, defaultValue: 'Failed to reset admin "{name}" user usage' }),
      })
    }
  }
}

function useAdminMutations(form: AdminForm) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const remove = useRemoveAdminById()
  const modify = useModifyAdminById()
  const reset = useResetAdminUsageById()
  const handleError = useDynamicErrorHandler()
  return {
    handleDelete: deleteAdminHandler(t, cache, remove.mutateAsync, error => handleError({ error, fields: [], form, contextKey: 'admins' })),
    handleToggleStatus: toggleAdminStatusHandler(t, cache, modify.mutateAsync),
    resetUsage: resetAdminUsageHandler(t, cache, reset.mutateAsync),
  }
}

export function useAdminManagement() {
  const { admin } = useAdmin()
  const permissions = {
    canCreateAdmins: hasPermission(admin, 'admins', 'create'),
    canUpdateAdmins: hasPermission(admin, 'admins', 'update'),
  }
  const [editingAdmin, setEditingAdmin] = useState<Partial<AdminDetails> | null>(null)
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const form = useForm<AdminFormValuesInput>({ resolver: zodResolver(adminFormSchema), defaultValues: adminFormDefaultValues })
  const editor = useAdminEditorActions({ form, editingAdmin, setEditingAdmin, setIsDialogOpen }, permissions)
  const mutations = useAdminMutations(form)
  return { ...permissions, editingAdmin, isDialogOpen, form, ...editor, ...mutations }
}
