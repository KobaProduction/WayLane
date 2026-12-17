import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Trash2 } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { apiKeyAdvanceSearchFormSchema, type ApiKeyAdvanceSearchFormValue, useApiKeyCopyState } from '@/features/manage-api-keys'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import type { BulkActionItem } from '@/shared/ui/bulk-actions-bar'
import {
  type APIKeyResponse, useBulkDeleteApiKeys, useRemoveApiKey, useRevokeApiKey, useListApiKeys,
  getListApiKeysQueryKey, type APIKeyStatus,
} from '@/shared/api/generated'

type Filters = { status?: APIKeyStatus[]; key_id?: number }

function useApiKeyPermissions() {
  const { admin } = useAdmin()
  return {
    canCreateApiKeys: hasPermission(admin, 'api_keys', 'create'),
    canUpdateApiKeys: hasPermission(admin, 'api_keys', 'update'),
    canDeleteApiKeys: hasPermission(admin, 'api_keys', 'delete'),
  }
}

function useApiKeyModal(permissions: ReturnType<typeof useApiKeyPermissions>) {
  const [editingApiKey, setEditingApiKey] = useState<APIKeyResponse | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const openCreate = () => {
    if (!permissions.canCreateApiKeys) return
    setEditingApiKey(null)
    setIsModalOpen(true)
  }
  const handleEdit = (key: APIKeyResponse) => {
    if (!permissions.canUpdateApiKeys) return
    setEditingApiKey(key)
    setIsModalOpen(true)
  }
  return { editingApiKey, isModalOpen, setIsModalOpen, openCreate, handleEdit }
}

function useApiKeyFilters() {
  const [filters, setFilters] = useState<Filters>({})
  const [isAdvanceSearchOpen, setIsAdvanceSearchOpen] = useState(false)
  const advanceSearchForm = useForm<ApiKeyAdvanceSearchFormValue>({
    resolver: zodResolver(apiKeyAdvanceSearchFormSchema), defaultValues: { status: [], key_id: undefined },
  })
  const handleAdvanceSearchSubmit = (values: ApiKeyAdvanceSearchFormValue) => {
    setFilters(prev => ({ ...prev, status: values.status?.length ? values.status : undefined, key_id: values.key_id }))
    setIsAdvanceSearchOpen(false)
  }
  const handleClearAdvanceSearch = () => {
    advanceSearchForm.reset({ status: [], key_id: undefined })
    setFilters(prev => ({ ...prev, status: undefined, key_id: undefined }))
  }
  return {
    filters, setFilters, isAdvanceSearchOpen, setIsAdvanceSearchOpen, advanceSearchForm,
    handleAdvanceSearchSubmit, handleClearAdvanceSearch,
  }
}

function useApiKeyResults(filters: Filters) {
  const { search, debouncedSearch, setSearch } = useDebouncedSearch('', 300)
  const { data: response, isLoading, isFetching, refetch } = useListApiKeys({
    name: debouncedSearch || undefined, status: filters.status?.[0], key_id: filters.key_id,
  })
  const apiKeys = response?.api_keys || []
  const activeSearch = (search || '').trim() !== '' || (debouncedSearch || '').trim() !== ''
  const activeFilters = !!filters.status?.length || filters.key_id !== undefined
  const isCurrentlyLoading = isLoading || (isFetching && !response)
  const empty = !isCurrentlyLoading && apiKeys.length === 0
  return {
    apiKeys, isCurrentlyLoading, isFetching, refetch, search, setSearch,
    isEmpty: empty && !activeSearch && !activeFilters, isSearchEmpty: empty && (activeSearch || activeFilters),
  }
}

function useApiKeyMutationRequests() {
  const queryClient = useQueryClient()
  const onSuccess = () => { void queryClient.invalidateQueries({ queryKey: getListApiKeysQueryKey() }) }
  const deleteMutation = useRemoveApiKey({ mutation: { onSuccess } })
  const bulkDeleteMutation = useBulkDeleteApiKeys({ mutation: { onSuccess } })
  const revokeMutation = useRevokeApiKey({ mutation: { onSuccess } })
  return { deleteMutation, bulkDeleteMutation, revokeMutation }
}

function useReissuedKey(t: TFunction) {
  const [newReissuedKey, setNewReissuedKey] = useState<string | null>(null)
  const { copied, setCopied, copyToClipboard } = useApiKeyCopyState(newReissuedKey, t)
  return { newReissuedKey, setNewReissuedKey, copyToClipboard, copied, setCopied }
}

function useSingleApiKeyActions(canDelete: boolean, t: TFunction, requests: ReturnType<typeof useApiKeyMutationRequests>) {
  const [keyToDelete, setKeyToDelete] = useState<APIKeyResponse | null>(null)
  const [keyToRevoke, setKeyToRevoke] = useState<APIKeyResponse | null>(null)
  const secret = useReissuedKey(t)
  const handleDelete = async () => {
    if (!keyToDelete || !canDelete) return
    try {
      await requests.deleteMutation.mutateAsync({ keyId: keyToDelete.id })
      toast.success(t('apiKeys.deleteSuccess'))
      setKeyToDelete(null)
    } catch (error: any) { toast.error(t('apiKeys.deleteFailed'), { description: error?.data?.detail || error?.message }) }
  }
  return {
    ...secret, keyToDelete, keyToRevoke, setKeyToDelete, setKeyToRevoke, handleDelete,
    handleRevoke: revokeApiKeyHandler(t, requests.revokeMutation, canDelete ? keyToRevoke : null, secret.setNewReissuedKey, setKeyToRevoke),
  }
}

function revokeApiKeyHandler(t: TFunction, request: ReturnType<typeof useRevokeApiKey>, key: APIKeyResponse | null,
  setSecret: (value: string) => void, clearKey: (value: null) => void,
) {
  return async () => {
    if (!key) return
    try {
      const response = await request.mutateAsync({ keyId: key.id })
      setSecret(response.api_key)
      toast.success(t('apiKeys.revokeSuccess'))
      clearKey(null)
    } catch (error: any) { toast.error(t('apiKeys.revokeFailed'), { description: error?.data?.detail || error?.message }) }
  }
}

function bulkDeletionHandler(t: TFunction, request: ReturnType<typeof useBulkDeleteApiKeys>, ids: number[], onSuccess: () => void) {
  return async () => {
    if (!ids.length) return
    try {
      const response = await request.mutateAsync({ data: { ids } })
      toast.success(t('success', { defaultValue: 'Success' }), {
        description: t('apiKeys.bulkDeleteSuccess', { count: response.count, defaultValue: '{{count}} API keys deleted successfully.' }),
      })
      onSuccess()
    } catch (error: any) {
      toast.error(t('error', { defaultValue: 'Error' }), {
        description: error?.data?.detail || error?.message || t('apiKeys.bulkDeleteFailed', { defaultValue: 'Failed to delete selected API keys.' }),
      })
    }
  }
}

function useApiKeyBulkActions(canDelete: boolean, t: TFunction, request: ReturnType<typeof useBulkDeleteApiKeys>) {
  const [selectedApiKeyIds, setSelectedApiKeyIds] = useState<number[]>([])
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)
  const selectedCount = selectedApiKeyIds.length
  const clearSelection = () => setSelectedApiKeyIds([])
  const onSuccess = () => {
    clearSelection()
    setConfirmBulkDelete(false)
  }
  const bulkActions: BulkActionItem[] = selectedCount && canDelete
    ? [{ key: 'delete', label: t('delete'), icon: Trash2, onClick: () => setConfirmBulkDelete(true), direct: true, destructive: true }]
    : []
  return {
    selectedApiKeyIds, setSelectedApiKeyIds, selectedCount, confirmBulkDelete, setConfirmBulkDelete, clearSelection, bulkActions,
    handleBulkDelete: bulkDeletionHandler(t, request, canDelete ? selectedApiKeyIds : [], onSuccess),
  }
}

export function useApiKeyDirectory() {
  const { t } = useTranslation()
  const permissions = useApiKeyPermissions()
  const modal = useApiKeyModal(permissions)
  const filters = useApiKeyFilters()
  const results = useApiKeyResults(filters.filters)
  const requests = useApiKeyMutationRequests()
  const single = useSingleApiKeyActions(permissions.canDeleteApiKeys, t, requests)
  const bulk = useApiKeyBulkActions(permissions.canDeleteApiKeys, t, requests.bulkDeleteMutation)
  const [viewMode, setViewMode] = usePersistedViewMode('view-mode:api-keys')
  return { ...permissions, ...modal, ...filters, ...results, ...requests, ...single, ...bulk, viewMode, setViewMode }
}
