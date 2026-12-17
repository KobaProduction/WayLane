import { debounce } from 'es-toolkit'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useCoreEditorStore } from './core-editor-store'

const APPLY_DEBOUNCE_MS = 420

function serializeCleanMonacoDraft(): void {
  const state = useCoreEditorStore.getState()
  if (!state.monacoDirty) state.syncMonacoFromDraft()
}

function applyMonacoEdits(): void {
  const state = useCoreEditorStore.getState()
  if (!state.monacoDirty || state.rawSectionPending) return
  const result = state.applyMonacoJson()
  if (result.ok) return
  try {
    JSON.parse(state.monacoJson)
    toast.error(result.error)
  } catch {
    /* incomplete JSON while editing */
  }
}

function useDebouncedMonacoApply(monacoJson: string, monacoDirty: boolean, rawSectionPending: boolean): void {
  const apply = useMemo(() => debounce(applyMonacoEdits, APPLY_DEBOUNCE_MS), [])
  useEffect(() => {
    if (!monacoDirty || rawSectionPending) {
      apply.cancel()
      return
    }
    apply()
    return () => apply.cancel()
  }, [monacoJson, monacoDirty, rawSectionPending, apply])
}

function structuredDraftSignature(state: ReturnType<typeof useCoreEditorStore.getState>): string {
  if (state.kind === 'wg') return JSON.stringify(state.wgDraft)
  return state.kind === 'xray' && state.xrayProfile ? JSON.stringify(state.xrayProfile) : ''
}

function useDebouncedMonacoSync(debounceMs: number): void {
  const sync = useMemo(() => debounce(serializeCleanMonacoDraft, debounceMs), [debounceMs])
  const previous = useRef('')
  useEffect(() => {
    const unsubscribe = useCoreEditorStore.subscribe(state => {
      const signature = structuredDraftSignature(state)
      if (signature === previous.current) return
      previous.current = signature
      if (!state.monacoDirty) sync()
    })
    return () => {
      unsubscribe()
      sync.cancel()
    }
  }, [sync])
}

/** Debounced structured draft → Monaco sync unless Monaco has unsaved user edits. */
export function useCoreDraftMonacoSync(debounceMs = 200) {
  const monacoJson = useCoreEditorStore(s => s.monacoJson)
  const monacoDirty = useCoreEditorStore(s => s.monacoDirty)
  const rawSectionPending = useCoreEditorStore(s => s.rawSectionPending)
  const syncMonacoFromDraft = useCoreEditorStore(s => s.syncMonacoFromDraft)
  useDebouncedMonacoApply(monacoJson, monacoDirty, rawSectionPending)
  useDebouncedMonacoSync(debounceMs)
  const forceSync = useCallback(() => {
    useCoreEditorStore.setState({ monacoDirty: false })
    syncMonacoFromDraft()
  }, [syncMonacoFromDraft])
  return { monacoDirty, forceSync }
}
