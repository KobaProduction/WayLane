import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { parseJsonSource, previewText } from '../lib/configuration-preview'
import type { CoreEditorSession } from '../lib/core-editor-session'

export type JsonBinding = {
  source: unknown
  plaintext?: boolean
  conflict?: boolean
  stage?: (document: Record<string, unknown>) => boolean | Promise<boolean>
  preview: ReactNode
  fallback?: ReactNode
}

type Next = 'preview' | 'form' | 'save'
type Edit = { text: string; base: string; source: unknown; revision: number | null }

function useJsonEdit(enabled: boolean, conflict?: boolean) {
  const [edit, setEdit] = useState<Edit>()
  const [invalid, setInvalid] = useState(false)
  const reset = () => { setEdit(undefined); setInvalid(false) }
  const wasConflicted = useRef(conflict)
  useEffect(() => {
    if (!enabled || (wasConflicted.current && !conflict)) reset()
    wasConflicted.current = conflict
  }, [enabled, conflict])
  return { edit, setEdit, invalid, setInvalid, reset }
}

function useJsonBuffer(binding: JsonBinding | undefined, revision: number | null) {
  const { edit, setEdit, invalid, setInvalid, reset } = useJsonEdit(!!binding, binding?.conflict)
  const source = binding?.source
  const plaintext = binding?.plaintext
  const base = useMemo(() => source ? previewText(source, plaintext) : '', [source, plaintext])
  const stale = !!edit && (edit.revision !== revision || base !== edit.base)
  function change(text: string) {
    setInvalid(false)
    setEdit(previous => {
      const current = previous ?? { source, base, revision }
      return text === current.base ? undefined : { ...current, text }
    })
  }
  return { text: edit?.text ?? base, edit, invalid, setInvalid, stale, change, reset, dirty: !!edit }
}

function useStageSource(binding: JsonBinding | undefined, buffer: ReturnType<typeof useJsonBuffer>, setNext: (to: Next) => void) {
  const { stale, edit, setInvalid, reset } = buffer
  const [busy, setBusy] = useState(false)
  const processing = useRef(false)
  async function apply(target: Next) {
    if (processing.current || stale) return
    if (!edit) { setNext(target); return }
    const document = parseJsonSource(edit.text, edit.source, binding?.plaintext)
    if (!document || !binding?.stage) { setInvalid(true); return }
    processing.current = true
    setBusy(true)
    try {
      if (!await binding.stage(document)) { setInvalid(true); return }
      reset()
      setNext(target)
    } catch { setInvalid(true) }
    finally { processing.current = false; setBusy(false) }
  }
  return { busy, apply }
}

export function useJsonMode(binding: JsonBinding | undefined, session: CoreEditorSession, returnToForm: () => void) {
  const [showPreview, setShowPreview] = useState(false)
  const [next, setNext] = useState<Next>()
  const buffer = useJsonBuffer(binding, session.revision)
  const { busy, apply } = useStageSource(binding, buffer, setNext)
  const enabled = !!binding
  useEffect(() => { if (!enabled) setShowPreview(false) }, [enabled])
  useEffect(() => {
    if (!next || busy) return
    setNext(undefined)
    if (next === 'preview') setShowPreview(true)
    if (next === 'form') returnToForm()
    if (next === 'save' && session.canSave) session.onSave()
  }, [next, busy, returnToForm, session])
  return { ...buffer, showPreview, busy, apply, showSource: () => setShowPreview(false) }
}

export function jsonSession(session: CoreEditorSession, mode: JsonMode, binding?: JsonBinding): CoreEditorSession {
  if (!mode.dirty && !mode.busy) return session
  return {
    ...session, undo: undefined, redo: undefined, navigationDirty: true, blockInDocumentNavigation: true,
    saving: session.saving || mode.busy, dirty: true, canSave: !mode.stale && !!binding?.stage,
    onSave: () => { void mode.apply('save') },
    onDiscard: mode.reset,
  }
}

export type JsonMode = ReturnType<typeof useJsonMode>
