import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import { isReadOnlyRole, type AdminRoleResponse } from '@/entities/admin-role'
import { useCreateRole, useDeleteRole } from '@/shared/api/generated'
import { queryClient } from '@/shared/lib/query-client'
import { refreshAdminRoleLists } from './refresh-admin-role-lists'
import { adminRoleFormDefaultValues, adminRoleFormFromResponse, adminRoleFormSchema, adminRoleFormToPayload, type AdminRoleFormValues, type AdminRoleFormValuesInput } from './admin-role-form'

interface AdminRoleActionsOptions {
  roles?: readonly AdminRoleResponse[] | null
  onOpenChange: (open: boolean, source?: HTMLElement | null) => void
}

function useRoleEditor(onOpenChange: AdminRoleActionsOptions['onOpenChange']) {
  const [editingRole, setEditingRole] = useState<AdminRoleResponse | null>(null)
  const form = useForm<AdminRoleFormValuesInput, unknown, AdminRoleFormValues>({
    resolver: zodResolver(adminRoleFormSchema),
    defaultValues: adminRoleFormDefaultValues,
  })
  const handleEdit = (role: AdminRoleResponse, source?: HTMLElement | null) => {
    setEditingRole(role)
    form.reset(adminRoleFormFromResponse(role))
    onOpenChange(true, source)
  }
  const handleDialogChange = (open: boolean) => {
    if (!open) {
      setEditingRole(null)
      form.reset(adminRoleFormDefaultValues)
    }
    onOpenChange(open)
  }
  return { form, editingRole, isReadOnly: editingRole ? isReadOnlyRole(editingRole) : false, handleEdit, handleDialogChange }
}

function duplicateRoleName(name: string, roles: AdminRoleActionsOptions['roles']) {
  const existing = new Set((roles || []).map(role => role.name.toLowerCase()))
  const base = `${name} (copy)`
  if (!existing.has(base.toLowerCase())) return base
  for (let index = 2; index < 1000; index += 1) {
    const next = `${name} (copy ${index})`
    if (!existing.has(next.toLowerCase())) return next
  }
  return `${base} ${Date.now()}`
}

function duplicateRoleHandler(createRole: ReturnType<typeof useCreateRole>, roles: AdminRoleActionsOptions['roles'], t: TFunction) {
  return async (role: AdminRoleResponse) => {
    try {
      const values = adminRoleFormSchema.parse({ ...adminRoleFormFromResponse(role), name: duplicateRoleName(role.name, roles) })
      await createRole.mutateAsync({ data: adminRoleFormToPayload(values) })
      toast.success(t('success', { defaultValue: 'Success' }), {
        description: t('adminRoles.duplicateSuccess', { name: role.name, defaultValue: 'Role "{{name}}" has been duplicated successfully.' }),
      })
      await refreshAdminRoleLists(queryClient)
    } catch (error: any) {
      toast.error(t('error', { defaultValue: 'Error' }), {
        description: error?.data?.detail || error?.message || t('adminRoles.duplicateFailed', { name: role.name, defaultValue: 'Failed to duplicate role "{{name}}".' }),
      })
    }
  }
}

function reportBulkRoleDeletion(t: TFunction, result: PromiseSettledResult<unknown>[]) {
  const failed = result.filter(entry => entry.status === 'rejected').length
  const succeeded = result.length - failed
  if (succeeded) {
    toast.success(t('success', { defaultValue: 'Success' }), {
      description: t('adminRoles.bulkDeleteSuccess', { count: succeeded, defaultValue: '{{count}} roles deleted successfully.' }),
    })
  }
  if (failed) {
    toast.error(t('error', { defaultValue: 'Error' }), {
      description: t('adminRoles.bulkDeletePartial', { count: failed, defaultValue: '{{count}} roles could not be deleted.' }),
    })
  }
}

function deleteRolesHandler(deleteRole: ReturnType<typeof useDeleteRole>, t: TFunction) {
  return async (roleIds: number[], onDeleted: () => void) => {
    if (!roleIds.length) return
    try {
      const result = await Promise.allSettled(roleIds.map(roleId => deleteRole.mutateAsync({ roleId })))
      reportBulkRoleDeletion(t, result)
      onDeleted()
      await refreshAdminRoleLists(queryClient)
    } catch (error: any) {
      toast.error(t('error', { defaultValue: 'Error' }), {
        description: error?.data?.detail || error?.message || t('adminRoles.bulkDeleteFailed', { defaultValue: 'Failed to delete selected roles.' }),
      })
    }
  }
}

export function useAdminRoleActions({ roles, onOpenChange }: AdminRoleActionsOptions) {
  const { t } = useTranslation()
  const editor = useRoleEditor(onOpenChange)
  const createRole = useCreateRole()
  const deleteRole = useDeleteRole()
  return {
    ...editor, isDeletingRoles: deleteRole.isPending,
    handleDuplicate: duplicateRoleHandler(createRole, roles, t),
    handleBulkDelete: deleteRolesHandler(deleteRole, t),
  }
}
