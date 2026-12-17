import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { isEmptyObject } from './isEmptyObject'

interface DynamicErrorHandlerProps {
  error: any
  fields: string[]
  form: any
  contextKey: string
}

type Translate = ReturnType<typeof useTranslation>['t']
type Form = DynamicErrorHandlerProps['form']
type ValidationError = { loc?: any; msg?: any }

function markArrayErrors(detail: ValidationError[], form: Form, fields?: string[]) {
  detail.forEach(error => {
    const field = error?.loc?.[1]
    if (field && (!fields || fields.includes(field))) {
      form.setError(field, { type: 'manual', message: error.msg })
    }
  })
}

function showFirstValidationError(first?: ValidationError) {
  const path = Array.isArray(first?.loc) ? first.loc.filter((part: unknown) => part !== 'body').join('.') : ''
  const prefix = path ? path + ': ' : ''
  toast.error(first?.msg ? prefix + first.msg : 'Validation error')
}

function invalidFieldMessage(field: string, contextKey: string, t: Translate): string {
  return t('validation.invalid', {
    field: t(contextKey + '.' + field, { defaultValue: field }),
    defaultValue: field + ' is invalid',
  })
}

function markObjectErrors(detail: Record<string, any>, props: DynamicErrorHandlerProps, t: Translate) {
  const { fields, contextKey, form } = props
  const firstField = Object.keys(detail)[0]
  const firstMessage = detail[firstField]

  Object.entries(detail).forEach(([field, message]) => {
    if (fields.includes(field)) {
      form.setError(field, {
        type: 'manual',
        message: typeof message === 'string' ? message : invalidFieldMessage(field, contextKey, t),
      })
    }
  })

  toast.error(firstMessage || invalidFieldMessage(firstField, contextKey, t))
}

function showValidationDetail(detail: unknown, props: DynamicErrorHandlerProps, t: Translate) {
  if (Array.isArray(detail)) {
    markArrayErrors(detail, props.form, props.fields)
    showFirstValidationError(detail[0])
  } else if (typeof detail === 'object' && detail !== null) {
    markObjectErrors(detail as Record<string, unknown>, props, t)
  } else if (typeof detail === 'string') {
    toast.error(detail)
  }
}

function structuredErrorMessage(data: any, form: Form) {
  if (typeof data === 'string') return data
  if (Array.isArray(data.detail)) {
    markArrayErrors(data.detail, form)
    return data.detail[0]?.msg || 'Validation error'
  }
  if (typeof data.detail === 'string') return data.detail
  return data.message || 'An unexpected error occurred'
}

function handleDynamicError(props: DynamicErrorHandlerProps, t: Translate) {
  const { error, form, contextKey } = props
  console.error('Operation failed:', error)
  console.error('Error response:', error?.response)
  form.clearErrors()

  const responseData = error?.response?._data || error?.response?.data || error?.data
  if (responseData && !isEmptyObject(responseData)) {
    showValidationDetail(responseData.detail, props, t)
  } else if (responseData) {
    toast.error(structuredErrorMessage(responseData, form))
  } else {
    toast.error(error?.message || t(contextKey + '.genericError', { defaultValue: 'An error occurred' }))
  }
}

const useDynamicErrorHandler = () => {
  const { t } = useTranslation()
  return (props: DynamicErrorHandlerProps) => handleDynamicError(props, t)
}

export default useDynamicErrorHandler
