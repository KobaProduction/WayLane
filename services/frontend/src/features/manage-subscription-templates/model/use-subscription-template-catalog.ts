import { useBulkDeleteSubscriptionTemplates, useBulkDisableSubscriptionTemplates, useBulkEnableSubscriptionTemplates, useGetSubscriptionTemplates, useModifySubscriptionTemplate, SubscriptionTemplateResponse } from '@/shared/api/generated'
import { createSubscriptionTemplateFormResolver, subscriptionTemplateFormDefaultValues, type SubscriptionTemplatesFromValueInput } from './subscription-template-form'
import { useState, useMemo, useCallback } from 'react'
import { useForm } from 'react-hook-form'
import { queryClient } from '@/shared/lib/query-client'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { useBulkEnabledSelection } from '@/shared/lib/use-bulk-enabled-selection'
import { catalogEmptyState, filterCatalogRows } from '@/shared/lib/catalog-search'
import { useDialogOpener } from '@/shared/lib/use-dialog-opener'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { bytesToFormGigabytes } from '@/shared/lib/formatByte'
import { hasPermission, useAdmin } from '@/entities/administrator'

type Text = ReturnType<typeof useTranslation>['t']

const bulkCopy = {
  delete: {
    success: ['templates.bulkDeleteSuccess', '{{count}} user templates deleted successfully.'],
    failure: ['templates.bulkDeleteFailed', 'Failed to delete selected user templates.'],
    title: ['templates.bulkDeleteTitle', 'Delete Selected User Templates'],
    prompt: ['templates.bulkDeletePrompt', 'Are you sure you want to delete {{count}} selected user templates? This action cannot be undone.'],
  },
  enable: {
    success: ['templates.bulkEnableSuccess', '{{count}} user templates enabled successfully.'],
    failure: ['templates.bulkEnableFailed', 'Failed to enable selected user templates.'],
    title: ['templates.bulkEnableTitle', 'Enable Selected User Templates'],
    prompt: ['templates.bulkEnablePrompt', 'Are you sure you want to enable {{count}} selected user templates?'],
  },
  disable: {
    success: ['templates.bulkDisableSuccess', '{{count}} user templates disabled successfully.'],
    failure: ['templates.bulkDisableFailed', 'Failed to disable selected user templates.'],
    title: ['templates.bulkDisableTitle', 'Disable Selected User Templates'],
    prompt: ['templates.bulkDisablePrompt', 'Are you sure you want to disable {{count}} selected user templates?'],
  },
} as const

function refreshTemplates() {
  void queryClient.invalidateQueries({ queryKey: ['/api/subscription_templates'] })
}

function useTemplatePermissions() {
  const { admin } = useAdmin()
  const canCreateTemplates = hasPermission(admin, 'templates', 'create')
  const canUpdateTemplates = hasPermission(admin, 'templates', 'update')
  const canDeleteTemplates = hasPermission(admin, 'templates', 'delete')
  const canUseBulkSelection = canUpdateTemplates || canDeleteTemplates
  return { canCreateTemplates, canUpdateTemplates, canDeleteTemplates, canUseBulkSelection }
}

function toTemplateValues(subscriptionTemplate: SubscriptionTemplateResponse) {
  return {
      name: subscriptionTemplate.name || undefined,
      status: subscriptionTemplate.status || undefined,
      data_limit: bytesToFormGigabytes(subscriptionTemplate.data_limit),
      hwid_limit: subscriptionTemplate.hwid_limit ?? null,
      expire_duration: subscriptionTemplate.expire_duration || undefined,
      method: subscriptionTemplate.extra_settings?.method || undefined,
      groups: subscriptionTemplate.group_ids || undefined,
      on_hold_timeout: typeof subscriptionTemplate.on_hold_timeout === 'number' ? subscriptionTemplate.on_hold_timeout : undefined,
      data_limit_reset_strategy: subscriptionTemplate.data_limit_reset_strategy || undefined,
      reset_usages: subscriptionTemplate.reset_usages || false,
  }
}

function useTemplateFormState(t: Text) {
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingSubscriptionTemplate, setEditingSubscriptionTemplate] = useState<SubscriptionTemplateResponse | null>(null)
  const form = useForm<SubscriptionTemplatesFromValueInput>({
    resolver: useMemo(() => createSubscriptionTemplateFormResolver(t), [t]),
    defaultValues: subscriptionTemplateFormDefaultValues,
  })
  const reset = useCallback(() => {
    setEditingSubscriptionTemplate(null)
    form.reset(subscriptionTemplateFormDefaultValues)
  }, [form])
  return { form, reset, isDialogOpen, setIsDialogOpen, editingSubscriptionTemplate, setEditingSubscriptionTemplate }
}

function useTemplateDialog(t: Text, { canCreateTemplates, canUpdateTemplates }: ReturnType<typeof useTemplatePermissions>) {
  const { form, reset, isDialogOpen, setIsDialogOpen, editingSubscriptionTemplate, setEditingSubscriptionTemplate } = useTemplateFormState(t)
  const opener = useDialogOpener()
  const handleEdit = (template: SubscriptionTemplateResponse) => {
    if (!canUpdateTemplates || isDialogOpen) return
    opener.capture()
    setEditingSubscriptionTemplate(template)
    form.reset(toTemplateValues(template))
    setIsDialogOpen(true)
  }
  const openCreate = useCallback(() => {
    if (!canCreateTemplates || isDialogOpen) return
    opener.capture()
    reset()
    setIsDialogOpen(true)
  }, [canCreateTemplates, isDialogOpen, opener.capture, reset])
  const finishClose = () => { reset(); setIsDialogOpen(false) }
  return { form, isDialogOpen, editingSubscriptionTemplate, handleEdit, openCreate, finishClose, restoreFocus: opener.restore }
}

function toggledTemplatePayload(template: SubscriptionTemplateResponse) {
  return {
          name: template.name,
          data_limit: template.data_limit,
          hwid_limit: template.hwid_limit,
          expire_duration: template.expire_duration,
          group_ids: template.group_ids,
          status: template.status,
          reset_usages: template.reset_usages,
          is_disabled: !template.is_disabled,
          data_limit_reset_strategy: template.data_limit_reset_strategy,
          on_hold_timeout: template.on_hold_timeout,
          extra_settings: template.extra_settings,
  }
}

function templateToggleMessage(template: SubscriptionTemplateResponse, t: Text, success: boolean) {
  if (success) return t(template.is_disabled ? 'templates.enableSuccess' : 'templates.disableSuccess', {
    name: template.name, defaultValue: `Template "{name}" has been ${template.is_disabled ? 'enabled' : 'disabled'} successfully`,
  })
  return t(template.is_disabled ? 'templates.enableFailed' : 'templates.disableFailed', {
    name: template.name, defaultValue: `Failed to ${template.is_disabled ? 'enable' : 'disable'} Template "{name}"`,
  })
}

function useToggleTemplate(t: Text, canUpdateTemplates: boolean) {
  const mutation = useModifySubscriptionTemplate()
  return async (template: SubscriptionTemplateResponse) => {
    if (!canUpdateTemplates) return
    try {
      await mutation.mutateAsync({ templateId: template.id, data: toggledTemplatePayload(template) })
      toast.success(t('success', { defaultValue: 'Success' }), { description: templateToggleMessage(template, t, true) })
      refreshTemplates()
    } catch {
      toast.error(t('error', { defaultValue: 'Error' }), { description: templateToggleMessage(template, t, false) })
    }
  }
}

function useTemplateQuery() {
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = usePersistedViewMode('view-mode:templates')
  const { data: result, isError, isLoading, isFetching, refetch } = useGetSubscriptionTemplates()
  const subscriptionTemplates = isError ? undefined : result
  const filteredTemplates = useMemo(() => filterCatalogRows(subscriptionTemplates, searchQuery, template => [template.name]), [subscriptionTemplates, searchQuery])
  const isCurrentlyLoading = isLoading || (isFetching && !subscriptionTemplates)
  const { isEmpty, isSearchEmpty } = catalogEmptyState(filteredTemplates, searchQuery, isCurrentlyLoading || isError)
  return { subscriptionTemplates, searchQuery, setSearchQuery, viewMode, setViewMode, filteredTemplates, refetch,
    isCurrentlyLoading, isEmpty, isFetching, isSearchEmpty, isError }
}

function useBulkTemplateMutations() {
  return { delete: useBulkDeleteSubscriptionTemplates(), enable: useBulkEnableSubscriptionTemplates(), disable: useBulkDisableSubscriptionTemplates() }
}

function useTemplateBulk(t: Text, templates: SubscriptionTemplateResponse[], rights: ReturnType<typeof useTemplatePermissions>) {
  const { selectedIds, setSelectedIds, state } = useBulkEnabledSelection({
    rows: templates, isDisabled: row => !!row.is_disabled,
    copy: bulkCopy, t, mutations: useBulkTemplateMutations(), refresh: refreshTemplates,
    allowed: { delete: rights.canDeleteTemplates, enable: rights.canUpdateTemplates, disable: rights.canUpdateTemplates },
  })
  return { ...state, selectedTemplateIds: selectedIds, setSelectedTemplateIds: setSelectedIds }
}

export function useSubscriptionTemplateCatalog() {
  const { t } = useTranslation()
  const rights = useTemplatePermissions()
  const { subscriptionTemplates, ...list } = useTemplateQuery()
  return {
    ...rights, ...list, ...useTemplateDialog(t, rights), ...useTemplateBulk(t, subscriptionTemplates ?? [], rights),
    handleToggleStatus: useToggleTemplate(t, rights.canUpdateTemplates),
  }
}

export type SubscriptionTemplateCatalogModel = ReturnType<typeof useSubscriptionTemplateCatalog>
