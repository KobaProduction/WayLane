import { invalidateConfigurations } from '@/entities/core-config'
import { type HostFormValues, hostToPayload } from '@/entities/host'
import { type BaseHost, createHost, modifyHost } from '@/shared/api/generated'
import { useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

interface HostSubmission {
  editingHost: BaseHost | null
  data: BaseHost[] | undefined
  canCreateHosts: boolean
  canUpdateHosts: boolean
}

function validationArrayMessage(detail: any[]) {
  const first = detail[0]
  return fieldMessage(first?.loc?.[1] || '', first?.msg || 'Validation error')
}

function fieldMessage(field: string, message: string) {
  return field ? field + ': ' + message : message
}

function objectFieldMessage(detail: Record<string, unknown>, t: TFunction) {
  const [field, value] = Object.entries(detail)[0]
  return fieldMessage(field, typeof value === 'string' ? value : t('validation.invalid', { field }))
}

function apiDetailMessage(detail: unknown, t: TFunction) {
  if (Array.isArray(detail)) return validationArrayMessage(detail)
  if (typeof detail === 'string') return detail
  if (typeof detail === 'object' && detail) return objectFieldMessage(detail as Record<string, unknown>, t)
  return 'Validation error'
}

function apiErrorMessage(error: any, t: TFunction) {
  if (typeof error === 'string') return error
  if (error?.detail) return apiDetailMessage(error.detail, t)
  return error?.message || t('hosts.genericError', { defaultValue: 'An unexpected error occurred' })
}

function hostSaveError(error: any, t: TFunction) {
  if (error?.response?._data) return apiErrorMessage(error.response._data, t)
  return error?.message || t('hosts.genericError', { defaultValue: 'An error occurred' })
}

async function submitHost(submission: HostSubmission, values: HostFormValues) {
  const id = submission.editingHost?.id
  const body = hostToPayload(values, submission.data, Boolean(id))
  if (id) await modifyHost(id, body)
  else await createHost(body)
}

function createHostSubmit(submission: HostSubmission, t: TFunction, refresh: () => Promise<unknown>) {
  return async (values: HostFormValues) => {
    try {
      const allowed = submission.editingHost?.id ? submission.canUpdateHosts : submission.canCreateHosts
      if (!allowed) {
        toast.error(t('permissionDenied', { defaultValue: 'Permission denied' }))
        return { status: 403 }
      }
      await submitHost(submission, values)
      await refresh()
      return { status: 200 }
    } catch (error) {
      toast.error(hostSaveError(error, t))
      return { status: 500 }
    }
  }
}

export function useHostSubmission(submission: HostSubmission) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  return createHostSubmit(submission, t, () => invalidateConfigurations(queryClient, 'visibility'))
}
