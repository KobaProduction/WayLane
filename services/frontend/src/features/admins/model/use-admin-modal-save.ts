import { upsertAdminInAdminsCache, type AdminDetails } from '@/entities/administrator'
import { useCreateAdmin, useModifyAdminById } from '@/shared/api/generated'
import { removeAuthToken } from '@/shared/lib/authStorage'
import useDynamicErrorHandler from '@/shared/lib/use-dynamic-errors'
import { useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useNavigate, type NavigateFunction } from 'react-router'
import { toast } from 'sonner'
import { createAdminPayload, editAdminPayload, optionalAdminDataLimit } from './admin-modal-payload'
import type { AdminModalProps } from './admin-modal-types'
import type { AdminFormValuesInput } from './admin-form'
import { editingOwnAdmin } from './use-admin-modal-passkeys'

const adminFieldNames = [
  'username', 'password', 'passwordConfirm', 'role_id', 'status', 'data_limit', 'sub_domain',
  'sub_template', 'support_url', 'profile_title', 'custom_variables', 'note', 'permission_overrides',
] as const

type AdminDraftLimit = ReturnType<typeof optionalAdminDataLimit>

interface SaveAdminContext {
  props: AdminModalProps
  cache: ReturnType<typeof useQueryClient>
  t: TFunction
  navigate: NavigateFunction
  close: () => void
  current: AdminDetails | null
}

async function endSessionAfterPasswordChange({ t, close, cache, navigate }: SaveAdminContext) {
  toast.success(t('admins.passwordChangedTitle', { defaultValue: 'Password changed' }), {
    description: t('admins.passwordChangedLogout', { defaultValue: 'Please sign in again with your new password.' }),
  })
  close()
  await cache.cancelQueries()
  removeAuthToken()
  cache.clear()
  navigate('/login', { replace: true })
}

async function updateAdmin(
  context: SaveAdminContext, request: ReturnType<typeof useModifyAdminById>['mutateAsync'],
  values: AdminFormValuesInput, adminId: number, limit: AdminDraftLimit,
) {
  const { props, cache, current, t, close } = context
  const updated = await request({ adminId, data: editAdminPayload(values, limit, !!props.form.formState.dirtyFields.status) })
  upsertAdminInAdminsCache(cache, updated as unknown as AdminDetails, { allowInsert: true })
  const passwordChanged = typeof values.password === 'string' && values.password.length > 0
  if (passwordChanged && editingOwnAdmin(props, current, values.username)) {
    await endSessionAfterPasswordChange(context)
    return
  }
  toast.success(t('admins.editSuccess', { name: values.username, defaultValue: 'Admin «{{name}}» has been updated successfully' }))
  close()
}

async function createAdmin(
  { cache, t, close }: SaveAdminContext, request: ReturnType<typeof useCreateAdmin>['mutateAsync'],
  values: AdminFormValuesInput, limit: AdminDraftLimit,
) {
  if (!values.password) return
  const created = await request({ data: createAdminPayload(values, values.password, limit) })
  upsertAdminInAdminsCache(cache, created as unknown as AdminDetails, { allowInsert: true })
  toast.success(t('admins.createSuccess', { name: values.username, defaultValue: 'Admin «{{name}}» has been created successfully' }))
  close()
}

function saveAdminHandler(
  context: SaveAdminContext, create: ReturnType<typeof useCreateAdmin>, modify: ReturnType<typeof useModifyAdminById>,
  handleError: ReturnType<typeof useDynamicErrorHandler>,
) {
  const { form, editingAdmin, editingAdminId } = context.props
  return async (values: AdminFormValuesInput) => {
    try {
      const limit = optionalAdminDataLimit(values.data_limit, !!editingAdmin, !!form.formState.dirtyFields.data_limit)
      if (editingAdmin && editingAdminId != null) await updateAdmin(context, modify.mutateAsync, values, editingAdminId, limit)
      else await createAdmin(context, create.mutateAsync, values, limit)
    } catch (error) { handleError({ error, fields: [...adminFieldNames], form, contextKey: 'admins' }) }
  }
}

export function useAdminModalSave(props: AdminModalProps, current: AdminDetails | null) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const handleError = useDynamicErrorHandler()
  const create = useCreateAdmin()
  const modify = useModifyAdminById()
  const close = () => {
    props.onOpenChange(false)
    props.form.reset()
  }
  const context = { props, current, t, navigate, cache, close }
  return { isSaving: create.isPending || modify.isPending, onSubmit: saveAdminHandler(context, create, modify, handleError) }
}
