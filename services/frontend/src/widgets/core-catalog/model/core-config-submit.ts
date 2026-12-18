import { findUnknownApiServices, numericCoreWriteFence, type CoreConfigFormValues } from '@/entities/core-config'
import type { useCreateCoreConfig, useModifyCoreConfig } from '@/shared/api/generated'
import { queryClient } from '@/shared/lib/query-client'
import type { TFunction } from 'i18next'
import type { UseFormReturn } from 'react-hook-form'
import { toast } from 'sonner'
import { coreWriteBody } from './core-write-body'
import { reportCoreSaveError } from './core-config-submit-errors'

type CoreForm = UseFormReturn<CoreConfigFormValues>
type CoreWriteBody = Parameters<ReturnType<typeof useCreateCoreConfig>['mutateAsync']>[0]['data']

interface Submission {
  form: CoreForm
  editingCore: boolean
  editingCoreId?: number
  editingCoreRevision?: number | null
  saveBlockedReason?: string
  t: TFunction
  closeModal: () => void
  createCoreMutation: ReturnType<typeof useCreateCoreConfig>
  modifyCoreMutation: ReturnType<typeof useModifyCoreConfig>
}

export function apiServicesUnknownMessage(names: string[], t: TFunction) {
  return t('coreConfigModal.apiServicesUnknown', {
    defaultValue: 'Unrecognized API service(s): {{names}}. Remove or fix them to save.',
    names: names.join(', '),
  })
}

function configError(form: CoreForm, message: string) {
  form.setError('config', { type: 'manual', message })
  toast.error(message)
}

function parsedConfig(values: CoreConfigFormValues, form: CoreForm) {
  try {
    return { value: JSON.parse(values.config) }
  } catch (error) {
    configError(form, error instanceof Error ? error.message : 'Invalid JSON')
    return null
  }
}

function validCoreWrite(body: CoreWriteBody, form: CoreForm, t: TFunction) {
  if (body.type === 'wg') return true
  const unknown = findUnknownApiServices(body.config)
  if (!unknown.length) return true
  configError(form, apiServicesUnknownMessage(unknown, t))
  return false
}

async function persistCore(values: CoreConfigFormValues, body: CoreWriteBody, submit: Submission): Promise<boolean> {
  if (!submit.editingCore) {
    await submit.createCoreMutation.mutateAsync({ data: body })
    return true
  }
  const fence = numericCoreWriteFence(false, submit.editingCoreRevision ?? null)
  if (fence === null || !submit.editingCoreId) return false
  const data = { ...body, ...fence }
  await submit.modifyCoreMutation.mutateAsync({
    coreId: submit.editingCoreId, data, params: { restart_nodes: values.restart_nodes ?? false },
  })
  return true
}

function notifyCoreSaved(values: CoreConfigFormValues, name: string, submit: Submission) {
  toast.success(submit.t(submit.editingCore ? 'coreConfigModal.editSuccess' : 'coreConfigModal.createSuccess', { name }))
  queryClient.invalidateQueries({ queryKey: ['/api/cores'] })
  queryClient.invalidateQueries({ queryKey: ['/api/cores/simple'] })
  submit.form.reset({ ...values, name })
  submit.closeModal()
}

export function createCoreSubmit(submit: Submission) {
  return async (values: CoreConfigFormValues) => {
    if (submit.saveBlockedReason) return
    try {
      const parsed = parsedConfig(values, submit.form)
      if (!parsed) return
      const body = coreWriteBody(values, parsed.value)
      if (!validCoreWrite(body, submit.form, submit.t)) return
      if (await persistCore(values, body, submit)) notifyCoreSaved(values, values.name.trim(), submit)
    } catch (error) {
      reportCoreSaveError(error, submit.form, submit.t)
    }
  }
}
