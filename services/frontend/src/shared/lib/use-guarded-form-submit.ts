import { useRef, type FormEventHandler } from 'react'
import type { FieldValues, SubmitHandler, UseFormReturn } from 'react-hook-form'

export function useGuardedFormSubmit<T extends FieldValues>(form: UseFormReturn<T>, onValid: SubmitHandler<T>) {
  const submitting = useRef(false)
  const isPending = form.formState.isSubmitting
  const onSubmit: FormEventHandler<HTMLFormElement> = event => {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    void form.handleSubmit(onValid)(event).finally(() => { submitting.current = false })
  }
  return { onSubmit, isPending, isSaving: () => submitting.current }
}
