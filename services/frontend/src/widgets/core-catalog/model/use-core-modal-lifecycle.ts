import { DEFAULT_XRAY_CORE_CONFIG_JSON } from '@/entities/core-config'
import { useCallback, useEffect, useState } from 'react'
import { type CoreForm } from './core-modal-model'
import { type CoreDocument } from './use-core-document'
import { type CoreKeyTools } from './use-core-key-tools'

function resetNewConfiguration(form: CoreForm) {
  form.reset({
    name: '',
    type: 'xray',
    config: DEFAULT_XRAY_CORE_CONFIG_JSON,
    excluded_inbound_ids: [],
    fallback_id: [],
    restart_nodes: false,
  })
}

function initializeCoreForm(form: CoreForm, editingCore: boolean) {
  if (!editingCore) return resetNewConfiguration(form)
  // Application to assigned servers is opt-in.
  form.setValue('restart_nodes', false)
  if (!form.getValues('type')) form.setValue('type', 'xray')
}

function resizeCoreEditor(isMobile: boolean) {
  const selector = isMobile ? '.ace_editor' : '.monaco-editor'
  if (document.querySelector(selector)) window.dispatchEvent(new Event('resize'))
}

export function useInitializeCoreModal(isDialogOpen: boolean, form: CoreForm, editingCore: boolean, isMobile: boolean) {
  useEffect(() => {
    if (!isDialogOpen) return
    initializeCoreForm(form, editingCore)
    const timer = setTimeout(() => resizeCoreEditor(isMobile), 300)
    return () => clearTimeout(timer)
  }, [isDialogOpen, editingCore, form, isMobile])
}

export function useCoreModalClose(isDialogOpen: boolean, document: CoreDocument, tools: CoreKeyTools) {
  const [isCodeEditorFullscreen, setIsCodeEditorFullscreen] = useState(false)
  const { setValidation } = document
  const { resetResult, setSelectedVlessVariant } = tools
  useEffect(() => {
    if (isDialogOpen) return
    setIsCodeEditorFullscreen(false)
    resetResult()
    setSelectedVlessVariant('x25519')
    setValidation({ isValid: true })
  }, [isDialogOpen, resetResult, setSelectedVlessVariant, setValidation])
  return { isCodeEditorFullscreen, setIsCodeEditorFullscreen }
}

const styles = `
  .monaco-editor-mobile .monaco-menu {
      background-color: var(--background) !important;
  }

  .monaco-editor-mobile .monaco-menu .action-item {
      background-color: var(--background) !important;
  }

  .monaco-editor-mobile .monaco-menu .action-item:hover {
      background-color: var(--muted) !important;
  }

  .monaco-editor-mobile .monaco-menu .action-item.disabled {
      opacity: 0.5;
  }

  .monaco-editor-mobile .monaco-menu .action-item .action-label {
      color: var(--foreground) !important;
  }

  .monaco-editor-mobile .monaco-menu .action-item:hover .action-label {
      color: var(--foreground) !important;
  }
  `


function useCoreEditorStyles(isMobile: boolean) {
  useEffect(() => {
    if (isMobile) return
    const styleElement = document.createElement('style')
    styleElement.textContent = styles
    document.head.appendChild(styleElement)
    return () => {
      document.head.removeChild(styleElement)
    }
  }, [isMobile])
}

function useMonacoRegistrationFilter(isMobile: boolean) {
  useEffect(() => {
    if (isMobile) return
    const originalError = console.error
    console.error = (...args) => {
      // Suppress the specific web component registration error
      if (args[0]?.message?.includes('custom element with name') && args[0]?.message?.includes('has already been defined')) {
        return
      }
      originalError.apply(console, args)
    }

    return () => {
      console.error = originalError
    }
  }, [isMobile])
}

export function useCoreEditorEnvironment(isMobile: boolean) {
  useCoreEditorStyles(isMobile)
  useMonacoRegistrationFilter(isMobile)
}

export function useCoreDialogControls(form: CoreForm, onOpenChange: (open: boolean) => void, isSaving: boolean) {
  const [discardChangesOpen, setDiscardChangesOpen] = useState(false)
  const closeModal = useCallback(() => {
    setDiscardChangesOpen(false)
    onOpenChange(false)
  }, [onOpenChange])
  function handleDialogOpenChange(open: boolean) {
    if (open) return onOpenChange(true)
    if (isSaving || form.formState.isSubmitting) return
    if (form.formState.isDirty) return setDiscardChangesOpen(true)
    closeModal()
  }
  function confirmDiscardChanges() {
    form.reset()
    closeModal()
  }
  return { closeModal, discardChangesOpen, setDiscardChangesOpen, handleDialogOpenChange, confirmDiscardChanges }
}
