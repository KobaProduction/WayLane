import { useRef, type FormEventHandler } from 'react'
import type { FieldValues, SubmitErrorHandler, SubmitHandler, UseFormReturn } from 'react-hook-form'

export function useGuardedFormSubmit<T extends FieldValues, Result extends FieldValues = T>(
  form: UseFormReturn<T, unknown, Result>, onValid: SubmitHandler<Result>, onInvalid?: SubmitErrorHandler<T>,
) {
  const submitting = useRef(false)
  const isPending = form.formState.isSubmitting
  const onSubmit: FormEventHandler<HTMLFormElement> = event => {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    void form.handleSubmit(onValid, onInvalid)(event).finally(() => { submitting.current = false })
  }
  return { onSubmit, isPending, isSaving: () => submitting.current }
}
