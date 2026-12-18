import { useState, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  apiKeyFormSchema, type ApiKeyFormValuesInput, type ApiKeyFormValues, apiKeyFormDefaultValues,
} from './api-key-form'
import {
  useCreateApiKey, useModifyApiKey, type APIKeyResponse, getListApiKeysQueryKey,
  type RolePermissions, useGetAdmins, useGetAdminsSimple,
} from '@/shared/api/generated'
import { useAdmin } from '@/entities/administrator'
import { useApiKeyCopyState } from './use-api-key-copy-state'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { limitRolePermissionsToAllowed, sanitizeRolePermissions, type RolePermissionFormMap } from '@/entities/admin-role'

export interface ApiKeyModalProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean) => void
  editingApiKey: APIKeyResponse | null
}

type ApiKeyForm = UseFormReturn<ApiKeyFormValuesInput, unknown, ApiKeyFormValues>
type CurrentAdmin = ReturnType<typeof useAdmin>['admin']
const EMPTY_PERMISSION_MAP: RolePermissionFormMap = {}

export function keyPermissionState(required: boolean, loading: boolean, failed: boolean, exactTarget: boolean) {
  if (!required) return 'ready'
  if (loading) return 'loading'
  return failed || !exactTarget ? 'unavailable' : 'ready'
}

const arePermissionMapsEqual = (a?: RolePermissionFormMap | null, b?: RolePermissionFormMap | null) =>
  JSON.stringify(a || {}) === JSON.stringify(b || {})

function getErrorDescription(error: unknown) {
  if (!error || typeof error !== 'object') return undefined
  const typed = error as { data?: { detail?: unknown }; message?: unknown }
  if (typeof typed.data?.detail === 'string') return typed.data.detail
  if (typeof typed.message === 'string') return typed.message
}

function keyFormDefaults(editing: APIKeyResponse | null, admin: CurrentAdmin): ApiKeyFormValuesInput {
  if (!editing) {
    return { ...apiKeyFormDefaultValues, admin_id: admin?.id ?? null, permissions: {}, inherit_permissions: true }
  }
  return {
    name: editing.name, admin_id: editing.admin_id, note: editing.note || '',
    permissions: sanitizeRolePermissions(editing.inherit_permissions ? admin?.role?.permissions : editing.permissions),
    inherit_permissions: editing.inherit_permissions ?? true, status: editing.status || 'active',
    expire_date: editing.expire_date,
  }
}

function useKeyFormReset(form: ApiKeyForm, props: ApiKeyModalProps, admin: CurrentAdmin, clearSecret: (key: null) => void) {
  const { editingApiKey, isDialogOpen } = props
  const boundary = useRef<string | null>(null)
  useEffect(() => {
    const next = isDialogOpen && admin ? admin.username + ':' + (editingApiKey?.id ?? 'new') : null
    if (boundary.current === next) return
    boundary.current = next
    form.reset(keyFormDefaults(editingApiKey, admin))
    clearSecret(null)
  }, [editingApiKey, form, isDialogOpen, admin, clearSecret])
}

function useTargetAdmin(form: ApiKeyForm, admin: CurrentAdmin, open: boolean) {
  const inheritPermissions = form.watch('inherit_permissions')
  const targetAdminId = form.watch('admin_id')
  const readTarget = admin?.role?.is_owner === true && open && !inheritPermissions && !!targetAdminId && targetAdminId !== admin?.id
  const query = useGetAdmins(readTarget && targetAdminId ? { ids: [targetAdminId] } : undefined, { query: { enabled: readTarget } })
  const targetAdmin = readTarget ? query.data?.admins?.find(item => item.id === targetAdminId) : admin
  const permissionState = keyPermissionState(readTarget, query.isPending || query.isFetching, query.isError, !!targetAdmin)
  const permissionCeiling = useMemo(() => {
    if (permissionState !== 'ready') return EMPTY_PERMISSION_MAP
    if (targetAdmin?.role?.is_owner) return undefined
    return sanitizeRolePermissions(targetAdmin?.role?.permissions)
  }, [permissionState, targetAdmin])
  return { permissionCeiling, inheritPermissions, permissionState, retryPermissions: query.refetch }
}

function useKeyPermissionEditor(form: ApiKeyForm, admin: CurrentAdmin, open: boolean) {
  const permissionsValue = form.watch('permissions') as RolePermissionFormMap
  const target = useTargetAdmin(form, admin, open)
  const { permissionCeiling, inheritPermissions, permissionState } = target
  const visiblePermissionCeiling = permissionCeiling
  const visiblePermissionsValue = useMemo(
    () => limitRolePermissionsToAllowed(permissionsValue, visiblePermissionCeiling),
    [permissionsValue, visiblePermissionCeiling],
  )
  useEffect(() => {
    if (inheritPermissions || permissionState !== 'ready') return
    const limited = limitRolePermissionsToAllowed(permissionsValue, permissionCeiling)
    if (!arePermissionMapsEqual(permissionsValue, limited)) form.setValue('permissions', limited, { shouldDirty: true })
  }, [form, inheritPermissions, permissionState, permissionCeiling, permissionsValue])
  return { ...target, visiblePermissionCeiling, visiblePermissionsValue }
}

function useApiKeySecret(onOpenChange: ApiKeyModalProps['onOpenChange']) {
  const { t } = useTranslation()
  const [createdKey, setCreatedKey] = useState<string | null>(null)
  const { copied, setCopied, copyToClipboard } = useApiKeyCopyState(createdKey, t)
  const handleOpenChange = (open: boolean) => {
    if (!open) { setCreatedKey(null); setCopied(false) }
    onOpenChange(open)
  }
  return { createdKey, setCreatedKey, copied, copyToClipboard, handleOpenChange }
}

function useApiKeySaveRequests() {
  const cache = useQueryClient()
  const onSuccess = () => { void cache.invalidateQueries({ queryKey: getListApiKeysQueryKey() }) }
  const create = useCreateApiKey({ mutation: { onSuccess } })
  const update = useModifyApiKey({ mutation: { onSuccess } })
  return { create, update, isSaving: create.isPending || update.isPending }
}

function apiKeyFields(values: ApiKeyFormValues, ceiling: RolePermissionFormMap | undefined) {
  const permissions = values.inherit_permissions ? {} : limitRolePermissionsToAllowed(values.permissions as RolePermissionFormMap, ceiling)
  return {
    name: values.name, note: values.note, permissions: permissions as RolePermissions,
    inherit_permissions: values.inherit_permissions, expire_date: values.expire_date as string | null | undefined,
  }
}

interface SaveKeyContext {
  props: ApiKeyModalProps
  isOwner: boolean
  access: ReturnType<typeof useKeyPermissionEditor>
  requests: ReturnType<typeof useApiKeySaveRequests>
  setCreatedKey: (value: string) => void
  t: TFunction
}

async function persistApiKey(values: ApiKeyFormValues, context: SaveKeyContext) {
  const { props: { editingApiKey, onOpenChange }, access, requests, isOwner, setCreatedKey, t } = context
  const common = apiKeyFields(values, access.permissionCeiling)
  if (editingApiKey) {
    await requests.update.mutateAsync({ keyId: editingApiKey.id, data: {
      ...common, admin_id: isOwner ? values.admin_id || undefined : undefined, status: values.status,
    } })
    toast.success(t('apiKeys.updateSuccess'))
    onOpenChange(false)
  } else {
    const response = await requests.create.mutateAsync({ data: { ...common, admin_id: values.admin_id || undefined } })
    setCreatedKey(response.api_key)
    toast.success(t('apiKeys.createSuccess'))
  }
}

function createKeySubmit(context: SaveKeyContext) {
  const { access, t, props } = context
  return async (values: ApiKeyFormValues) => {
    if (!values.inherit_permissions && access.permissionState !== 'ready') {
      toast.info(t(access.permissionState === 'loading' ? 'loading' : 'catalogFeedback.permissionLoadFailed'))
      return
    }
    try { await persistApiKey(values, context) }
    catch (error) {
      toast.error(props.editingApiKey ? t('apiKeys.updateFailed') : t('apiKeys.createFailed'), { description: getErrorDescription(error) })
    }
  }
}

export function useApiKeyModal(props: ApiKeyModalProps) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const isOwner = admin?.role?.is_owner === true
  const adminsQuery = useGetAdminsSimple({ all: true }, { query: { enabled: isOwner && props.isDialogOpen } })
  const form = useForm<ApiKeyFormValuesInput, unknown, ApiKeyFormValues>({
    resolver: zodResolver(apiKeyFormSchema), defaultValues: apiKeyFormDefaultValues,
  })
  const secret = useApiKeySecret(props.onOpenChange)
  useKeyFormReset(form, props, admin, secret.setCreatedKey)
  const access = useKeyPermissionEditor(form, admin, props.isDialogOpen)
  const requests = useApiKeySaveRequests()
  return {
    ...access, ...secret, form, isOwner, adminsQuery, admins: adminsQuery.data?.admins || [], isSaving: requests.isSaving,
    onSubmit: createKeySubmit({ props, isOwner, access, requests, setCreatedKey: secret.setCreatedKey, t }),
  }
}
