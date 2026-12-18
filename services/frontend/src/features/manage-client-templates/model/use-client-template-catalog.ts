import { useBulkDeleteClientTemplates, useGetClientTemplates, ClientTemplateResponse } from '@/shared/api/generated'
import { clientTemplateFormDefaultValues, clientTemplateFormSchema, type ClientTemplateFormValues } from './client-template-form'
import { useState, useMemo, useCallback } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useTranslation } from 'react-i18next'
import { catalogEmptyState, filterCatalogRows } from '@/shared/lib/catalog-search'
import { useDialogOpener } from '@/shared/lib/use-dialog-opener'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { toast } from 'sonner'
import { queryClient } from '@/shared/lib/query-client'
import { hasPermission, useAdmin } from '@/entities/administrator'

type Text = ReturnType<typeof useTranslation>['t']

function useClientPermission() {
  const { admin } = useAdmin()
  const canCreateTemplates = hasPermission(admin, 'client_templates', 'create')
  const canUpdateTemplates = hasPermission(admin, 'client_templates', 'update')
  const canDeleteTemplates = hasPermission(admin, 'client_templates', 'delete')
  return { canCreateTemplates, canUpdateTemplates, canDeleteTemplates }
}

function useClientList() {
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = usePersistedViewMode('view-mode:client-templates')
  const { data, isError, isLoading, isFetching, refetch } = useGetClientTemplates()
  const filteredTemplates = useMemo(() => filterCatalogRows(isError ? [] : data?.templates || [], searchQuery, template => [template.name, template.template_type]), [data, isError, searchQuery])
  const isCurrentlyLoading = isLoading || (isFetching && !data)
  const { isEmpty, isSearchEmpty } = catalogEmptyState(filteredTemplates, searchQuery, isCurrentlyLoading || isError)
  return { searchQuery, setSearchQuery, viewMode, setViewMode, filteredTemplates, refetch,
    isCurrentlyLoading, isEmpty, isFetching, isSearchEmpty, isError }
}

function bulkClientError(t: Text, error: unknown) {
  const info = error as { data?: { detail?: string }; message?: string } | null
  return info?.data?.detail || info?.message || t('clientTemplates.bulkDeleteFailed', { defaultValue: 'Failed to delete selected client templates.' })
}

async function deleteSelectedClients(t: Text, ids: number[], mutation: ReturnType<typeof useBulkDeleteClientTemplates>, clear: () => void) {
  try {
    const response = await mutation.mutateAsync({ data: { ids } })
      toast.success(t('success', { defaultValue: 'Success' }), {
        description: t('clientTemplates.bulkDeleteSuccess', {
          count: response.count,
          defaultValue: '{{count}} client templates deleted successfully.',
        }),
      })
    clear()
    void queryClient.invalidateQueries({ queryKey: ['/api/client_templates'] })
  } catch (error) {
    toast.error(t('error', { defaultValue: 'Error' }), { description: bulkClientError(t, error) })
  }
}

function useClientBulk(t: Text, canDeleteTemplates: boolean) {
  const [selectedTemplateIds, setSelectedTemplateIds] = useState<number[]>([])
  const [bulkAction, setBulkAction] = useState<'delete' | null>(null)
  const bulkDeleteClientTemplatesMutation = useBulkDeleteClientTemplates()
  const clearSelection = () => setSelectedTemplateIds([])
  const clear = () => {
    clearSelection()
    setBulkAction(null)
  }
  const handleBulkDelete = async () => {
    if (!canDeleteTemplates || !selectedTemplateIds.length) return
    return deleteSelectedClients(t, selectedTemplateIds, bulkDeleteClientTemplatesMutation, clear)
  }
  return { bulkAction, setBulkAction, selectedTemplateIds, setSelectedTemplateIds, clearSelection,
    bulkDeletePending: bulkDeleteClientTemplatesMutation.isPending, handleBulkDelete }
}

function clientTemplateValues(template: ClientTemplateResponse) {
  return { name: template.name, template_type: template.template_type, content: template.content, is_default: template.is_default }
}

function useClientFormState() {
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<ClientTemplateResponse | null>(null)
  const form = useForm<ClientTemplateFormValues>({
    resolver: zodResolver(clientTemplateFormSchema),
    defaultValues: clientTemplateFormDefaultValues as ClientTemplateFormValues,
  })
  const reset = useCallback(() => {
    setEditingTemplate(null)
    form.reset(clientTemplateFormDefaultValues as ClientTemplateFormValues)
  }, [form])
  return { form, reset, isDialogOpen, setIsDialogOpen, editingTemplate, setEditingTemplate }
}

function useClientTemplateDialog({ canCreateTemplates, canUpdateTemplates }: ReturnType<typeof useClientPermission>) {
  const { form, reset, isDialogOpen, setIsDialogOpen, editingTemplate, setEditingTemplate } = useClientFormState()
  const opener = useDialogOpener()
  const handleEdit = (template: ClientTemplateResponse) => {
    if (!canUpdateTemplates || isDialogOpen) return
    opener.capture()
    setEditingTemplate(template)
    form.reset(clientTemplateValues(template))
    setIsDialogOpen(true)
  }
  const openCreate = useCallback(() => {
    if (!canCreateTemplates || isDialogOpen) return
    opener.capture()
    reset()
    setIsDialogOpen(true)
  }, [canCreateTemplates, isDialogOpen, opener.capture, reset])
  const finishClose = () => { reset(); setIsDialogOpen(false) }
  return { form, isDialogOpen, editingTemplate, handleEdit, openCreate, finishClose, restoreFocus: opener.restore }
}

export function useClientTemplateCatalog() {
  const { t } = useTranslation()
  const permissions = useClientPermission()
  return { ...permissions, ...useClientList(), ...useClientBulk(t, permissions.canDeleteTemplates), ...useClientTemplateDialog(permissions) }
}

export type ClientTemplateCatalogModel = ReturnType<typeof useClientTemplateCatalog>
