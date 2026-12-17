import type { CoreConfigFormValues } from '@/entities/core-config'
import { isEmptyObject } from '@/shared/lib/isEmptyObject'
import type { TFunction } from 'i18next'
import type { UseFormReturn } from 'react-hook-form'
import { toast } from 'sonner'

type CoreForm = UseFormReturn<CoreConfigFormValues>
const validationFields = new Set(['name', 'type', 'config', 'fallback_id', 'excluded_inbound_ids'])

function invalidFieldMessage(field: string, t: TFunction) {
  return t('validation.invalid', {
    field: t('coreConfigModal.' + field, { defaultValue: field }),
    defaultValue: field + ' is invalid',
  })
}

function reportFetchFieldErrors(detail: Record<string, any>, form: CoreForm, t: TFunction) {
  for (const [field, message] of Object.entries(detail)) {
    if (!validationFields.has(field)) continue
    form.setError(field as keyof CoreConfigFormValues, {
      type: 'manual',
      message: typeof message === 'string' ? message : invalidFieldMessage(field, t),
    })
  }
  const firstField = Object.keys(detail)[0]
  toast.error(detail[firstField] || invalidFieldMessage(firstField, t))
}

function reportFetchDetail(detail: unknown, form: CoreForm, t: TFunction) {
  if (!detail) return
  if (typeof detail === 'string') {
    toast.error(detail)
  } else if (typeof detail === 'object' && !Array.isArray(detail)) {
    reportFetchFieldErrors(detail as Record<string, any>, form, t)
  }
}

function reportLocatedFields(errors: any[], form: CoreForm) {
  for (const { loc, msg } of errors) {
    if (loc?.[1]) form.setError(loc[1], { type: 'manual', message: msg })
  }
  return errors[0]?.msg || 'Validation error'
}

function apiDetailMessage(detail: unknown, form: CoreForm) {
  if (Array.isArray(detail)) return reportLocatedFields(detail, form)
  return typeof detail === 'string' ? detail : 'Validation error'
}

function apiErrorMessage(error: any, form: CoreForm) {
  if (typeof error === 'string') return error
  if (error?.detail) return apiDetailMessage(error.detail, form)
  return error?.message || 'An unexpected error occurred'
}

export function reportCoreSaveError(error: any, form: CoreForm, t: TFunction) {
  console.error('Core config operation failed:', error)
  console.error('Error response:', error?.response)
  form.clearErrors()
  const response = error?.response
  if (response?._data && !isEmptyObject(response._data)) {
    reportFetchDetail(response._data.detail, form, t)
    return
  }
  if (response?.data) {
    toast.error(apiErrorMessage(response.data, form))
    return
  }
  toast.error(error?.message || t('coreConfigModal.genericError', { defaultValue: 'An error occurred' }))
}
