import { DEFAULT_XRAY_CORE_CONFIG_JSON, createWireGuardCoreConfigJson, generateWireGuardKeyPair, type CoreBackendType, withAmneziaCorePreset, asPlainWireGuardCore } from '@/entities/core-config'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { type CoreForm } from './core-modal-model'
import { type CoreDocument } from './use-core-document'
import { type CoreKeyTools } from './use-core-key-tools'

function backendTemplate(type: CoreBackendType, setGeneratedWireGuardKeyPair: CoreKeyTools['setGeneratedWireGuardKeyPair']) {
  if (type !== 'wg') return DEFAULT_XRAY_CORE_CONFIG_JSON
  const keyPair = generateWireGuardKeyPair()
  setGeneratedWireGuardKeyPair(keyPair)
  const plain = JSON.parse(createWireGuardCoreConfigJson(keyPair)) as Record<string, unknown>
  return JSON.stringify(withAmneziaCorePreset(plain), null, 2)
}

function useCoreBackendTemplate(form: CoreForm, validateJsonContent: CoreDocument['validateJsonContent'], debouncedConfigChange: CoreDocument['debouncedConfigChange'], setGeneratedWireGuardKeyPair: CoreKeyTools['setGeneratedWireGuardKeyPair']) {
  return useCallback(
    (nextBackendType: CoreBackendType) => {
      const defaultTemplate = backendTemplate(nextBackendType, setGeneratedWireGuardKeyPair)
      form.setValue('config', defaultTemplate, { shouldDirty: true, shouldValidate: true })
      validateJsonContent(defaultTemplate)
      debouncedConfigChange(defaultTemplate)
    },
    [debouncedConfigChange, form, validateJsonContent, setGeneratedWireGuardKeyPair],
  )
}

function createWireGuardTemplate(transform: (config: Record<string, unknown>) => Record<string, unknown>, form: CoreForm, validateJsonContent: CoreDocument['validateJsonContent'], debouncedConfigChange: CoreDocument['debouncedConfigChange'], failure: () => void) {
  return () => {
    try {
      const config = JSON.parse(form.getValues('config')) as Record<string, unknown>
      const next = JSON.stringify(transform(config), null, 2)
      form.setValue('config', next, { shouldDirty: true, shouldValidate: true })
      validateJsonContent(next)
      debouncedConfigChange(next)
    } catch { failure() }
  }
}

function useWireGuardTemplates(form: CoreForm, validateJsonContent: CoreDocument['validateJsonContent'], debouncedConfigChange: CoreDocument['debouncedConfigChange']) {
  const { t } = useTranslation()
  const failed = useCallback(() => toast.error(t('coreConfigModal.invalidJson', { defaultValue: 'Invalid WireGuard JSON configuration' })), [t])
  const applyAmneziaWGTemplate = useMemo(() => createWireGuardTemplate(withAmneziaCorePreset, form, validateJsonContent, debouncedConfigChange, failed), [form, validateJsonContent, debouncedConfigChange, failed])
  const applyPlainWireGuardTemplate = useMemo(() => createWireGuardTemplate(asPlainWireGuardCore, form, validateJsonContent, debouncedConfigChange, failed), [form, validateJsonContent, debouncedConfigChange, failed])
  return { applyAmneziaWGTemplate, applyPlainWireGuardTemplate }
}

export function useCoreTemplates(form: CoreForm, { validateJsonContent, debouncedConfigChange }: CoreDocument, setGeneratedWireGuardKeyPair: CoreKeyTools['setGeneratedWireGuardKeyPair']) {
  const useDefaultTemplate = useCoreBackendTemplate(form, validateJsonContent, debouncedConfigChange, setGeneratedWireGuardKeyPair)
  return { applyBackendTemplate: useDefaultTemplate, ...useWireGuardTemplates(form, validateJsonContent, debouncedConfigChange) }
}
