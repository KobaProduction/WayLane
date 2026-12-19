import { findUnknownApiServices, getSelectedOptional, setOptionalService } from '@/entities/core-config'
import { debounce } from 'es-toolkit'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { type CoreForm, type ValidationResult } from './core-modal-model'

type SetValidation = (result: ValidationResult) => void

function jsonSyntaxError(value: string) {
  try {
    JSON.parse(value)
    return null
  } catch (error) {
    return { message: error instanceof Error ? error.message : 'Invalid JSON' }
  }
}

function createJsonValidator(setValidation: SetValidation) {
  return (value: string, showToast = false) => {
    const error = jsonSyntaxError(value)
    if (!error) {
      setValidation({ isValid: true })
      return true
    }
    setValidation({ isValid: false, error: error.message })
    if (showToast) toast.error(error.message, { duration: 3000 })
    return false
  }
}

function createMarkerValidator(setValidation: SetValidation, form: CoreForm, validateJsonContent: ReturnType<typeof createJsonValidator>) {
  return (markers: any[]) => {
    // Monaco editor provides validation markers
    const hasErrors = markers.length > 0
    if (hasErrors) {
      setValidation({
        isValid: false,
        error: markers[0].message,
      })
      toast.error(markers[0].message, {
        duration: 3000,
      })
    } else {
      validateJsonContent(form.getValues().config, true)
    }
  }
}

function useDocumentValidation(form: CoreForm) {
  const [validation, setValidation] = useState<ValidationResult>({ isValid: true })
  const validateJsonContent = useMemo(() => createJsonValidator(setValidation), [])
  const handleEditorValidation = useMemo(() => createMarkerValidator(setValidation, form, validateJsonContent), [form, validateJsonContent])
  const handleAceEditorChange = useCallback(
    (value: string, onChange: (value: string) => void) => {
      onChange(value)
      validateJsonContent(value)
    },
    [validateJsonContent],
  )

  return { validation, setValidation, validateJsonContent, handleEditorValidation, handleAceEditorChange }
}

function derivedApiServices(watchedConfig: string) {
    let parsed: unknown = null
    try {
      parsed = JSON.parse(watchedConfig || '{}')
    } catch {
      parsed = null
    }
    return {
      selectedApiServices: getSelectedOptional(parsed),
      unknownApiServices: findUnknownApiServices(parsed),
    }
}

function readPlainConfig(value: string) {
  try {
    const parsed: unknown = JSON.parse(value || '{}')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch { return null }
}

function useXrayServices(form: CoreForm, watchedConfig: string, validateJsonContent: ReturnType<typeof createJsonValidator>) {
  const services = useMemo(() => derivedApiServices(watchedConfig), [watchedConfig])
  const handleToggleApiService = useCallback((service: string, enabled: boolean) => {
    const config = readPlainConfig(form.getValues('config'))
    if (!config) return
    const next = JSON.stringify(setOptionalService(config, service, enabled), null, 2)
    form.setValue('config', next, { shouldDirty: true, shouldValidate: true })
    validateJsonContent(next)
  }, [form, validateJsonContent])
  return { ...services, handleToggleApiService }
}

function inboundTagsInDocument(value: string): string[] {
  try {
    const document = JSON.parse(value)
    if (!Array.isArray(document.inbounds)) return []
    return document.inbounds.filter((inbound: any) => typeof inbound.tag === 'string' && inbound.tag.trim() !== '').map((inbound: any) => inbound.tag)
  } catch { return [] }
}

function useCoreInboundTags(form: CoreForm, watchedConfig: string) {
  const [inboundTags, setInboundTags] = useState<string[]>([])
  const debouncedConfigChange = useMemo(() => debounce((value: string) => {
    setInboundTags(inboundTagsInDocument(value))
  }, 300), [form])
  useEffect(() => {
    const value = form.getValues().config
    if (value) debouncedConfigChange(value)
  }, [watchedConfig, debouncedConfigChange, form])
  return { inboundTags, debouncedConfigChange }
}

export function useCoreDocument(form: CoreForm) {
  const watchedConfig = form.watch('config')
  const validation = useDocumentValidation(form)
  const api = useXrayServices(form, watchedConfig, validation.validateJsonContent)
  const tags = useCoreInboundTags(form, watchedConfig)
  return { ...validation, ...api, ...tags }
}

export type CoreDocument = ReturnType<typeof useCoreDocument>
