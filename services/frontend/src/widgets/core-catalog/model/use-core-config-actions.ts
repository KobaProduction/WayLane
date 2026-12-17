import type { TFunction } from 'i18next'
import { useCreateCoreConfig, useModifyCoreConfig } from '@/shared/api/generated'
import { useCallback } from 'react'
import { type FieldErrors } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { type CoreConfigFormValues } from '@/entities/core-config'
import { createCoreSubmit } from './core-config-submit'
import { useCoreDialogControls } from './use-core-modal-lifecycle'
import { type CoreConfigModalProps } from './core-modal-model'

function reportInvalidSubmission(errors: FieldErrors<CoreConfigFormValues>, t: TFunction) {
  const nameError = errors.name?.message
  const configError = errors.config?.message
  if (typeof nameError === 'string') return toast.error(nameError)
  if (typeof configError === 'string') return toast.error(configError)
  toast.error(t('coreConfigModal.nameRequired', { defaultValue: 'Core name is required' }))
}

export function useCoreConfigActions(props: CoreConfigModalProps) {
  const { t } = useTranslation()
  const createCoreMutation = useCreateCoreConfig()
  const modifyCoreMutation = useModifyCoreConfig()
  const isSaving = createCoreMutation.isPending || modifyCoreMutation.isPending
  const controls = useCoreDialogControls(props.form, props.onOpenChange, isSaving)
  const onSubmit = createCoreSubmit({ ...props, t, closeModal: controls.closeModal, createCoreMutation, modifyCoreMutation })
  const onInvalidSubmit = useCallback((errors: FieldErrors<CoreConfigFormValues>) => reportInvalidSubmission(errors, t), [t])
  return { ...controls, onSubmit, onInvalidSubmit, isSaving }
}
