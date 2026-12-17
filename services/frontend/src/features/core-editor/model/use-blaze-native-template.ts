
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { NativeTemplateType } from '@/entities/core-config'
import { $fetch } from '@/shared/api/http'
import { emptyProjection, parseProjection, pointerOffset } from '../lib/blaze-protected-file'
import { getCoreEditorAdapter } from '../lib/core-editor-adapters'
import type { BlazeEntryChange } from '../lib/blaze-document-draft'
import { protectedNativeJsonOutline, type NativePresetTarget } from '../lib/native-preset-slots'
import type { NativeRoutingGraph } from '../ui/blaze/routing-links'
import {
  addNativeTemplate, containsUnresolvedTemplate, parsedNativeAdditions, parsedNativeReplacement,
  nativeReplacementExample, nativeReplacementIdentityMatches, NATIVE_REPLACEMENT_TEMPLATES,
} from '../ui/blaze/native-template-append'
import type { NativeTemplateEditorProps } from './blaze-native-template-contract'
import { useNativeProjectionFiles } from './use-native-projection-files'

const blazeModelAdapter = getCoreEditorAdapter('blazecore')

export type { NativeTemplateEditorProps } from './blaze-native-template-contract'

export type NativeTemplateMode = 'append' | 'replace' | 'inspect' | 'edit'
type TargetKind = 'listener' | 'group'
type Text = (key: string, values?: Record<string, string | number>) => string
type Outline = {
  revision: number
  targets: NativePresetTarget[]
  bindings: Array<{ target_pointer: string | null; insertion_mode: string; name: string }>
}
type ProtectedResponse = { revision: number; entries: Record<string, unknown>[]; document: unknown }

type JsonEditor = {
  focus: () => void
  gotoLine?: (line: number, column: number) => void
  setPosition?: (position: { lineNumber: number; column: number }) => void
  revealPositionInCenter?: (position: { lineNumber: number; column: number }) => void
}

function revealIssue(editor: JsonEditor, offset: number, draft: string) {
  const lines = draft.slice(0, offset).split('\n')
  const position = { lineNumber: lines.length, column: lines[lines.length - 1].length + 1 }
  editor.setPosition?.(position)
  editor.revealPositionInCenter?.(position)
  editor.gotoLine?.(position.lineNumber, position.column - 1)
  editor.focus()
}

function useIssuePointer(issue: NativeTemplateEditorProps['issue'], protectedDraft: string) {
  const codeEditor = useRef<JsonEditor | null>(null)
  const goToIssue = useCallback(() => {
    if (!issue || !codeEditor.current) return
    const offset = pointerOffset(protectedDraft, issue.pointer)
    if (offset != null) revealIssue(codeEditor.current, offset, protectedDraft)
  }, [issue, protectedDraft])
  useEffect(() => { if (issue) goToIssue() }, [goToIssue, issue])
  return { codeEditor, goToIssue }
}

function useNativeEditorState(props: NativeTemplateEditorProps) {
  const { initialTemplate, protectedSnapshot, protectedDraft, revision } = props
  const [mode, setMode] = useState<NativeTemplateMode>(
    initialTemplate && (!protectedSnapshot || protectedSnapshot.document === protectedDraft) ? 'append' : 'edit')
  const [targetKind, setTargetKind] = useState<TargetKind>('listener')
  const [targetName, setTargetName] = useState('')
  const [template, setTemplate] = useState<NativeTemplateType>(initialTemplate ?? 'wireguard-server')
  const [draft, setDraft] = useState('[]')
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const currentRevision = useRef(revision)
  const submitted = useRef(false)
  return {
    mode, setMode, targetKind, setTargetKind, targetName, setTargetName, template, setTemplate, draft, setDraft,
    pending, setPending, confirm, setConfirm, currentRevision, submitted,
  }
}

type State = ReturnType<typeof useNativeEditorState>

function useNativeInventory(configId: string, revision: number, mode: NativeTemplateMode) {
  const [inventory, setInventory] = useState<NativeRoutingGraph | null>(null)
  const [inventoryError, setInventoryError] = useState(false)
  const [inventoryLoading, setInventoryLoading] = useState(false)
  useEffect(() => {
    if (mode !== 'replace') return
    let cancelled = false
    setInventoryError(false)
    setInventory(null)
    setInventoryLoading(true)
    void $fetch<NativeRoutingGraph>(`/api/core-configurations/blazecore/${configId}/routing-links`, { retry: 0 })
      .then(result => { if (!cancelled) setInventory(result) })
      .catch(() => { if (!cancelled) { setInventoryError(true); setInventory(null) } })
      .finally(() => { if (!cancelled) setInventoryLoading(false) })
    return () => { cancelled = true }
  }, [configId, mode, revision])
  return { inventory, inventoryError, inventoryLoading }
}

function useNativeOutline(configId: string, revision: number, mode: NativeTemplateMode) {
  const [outline, setOutline] = useState<Outline | null>(null)
  const [outlineLoading, setOutlineLoading] = useState(false)
  const [outlineError, setOutlineError] = useState(false)
  useEffect(() => {
    if (mode !== 'inspect') return
    let cancelled = false
    setOutlineLoading(true)
    setOutlineError(false)
    void $fetch<Outline>(
      `/api/core-configurations/blazecore/${configId}/preset-bindings`, { retry: 0 },
    ).then(result => { if (!cancelled) setOutline(result) })
      .catch(() => { if (!cancelled) { setOutlineError(true); setOutline(null) } })
      .finally(() => { if (!cancelled) setOutlineLoading(false) })
    return () => { cancelled = true }
  }, [configId, mode, revision])
  return { outline, outlineLoading, outlineError }
}

function useRedactedOutline(outline: Outline | null, revision: number) {
    return useMemo(() => outline && outline.revision === revision
      ? JSON.stringify(protectedNativeJsonOutline(outline.targets, revision, outline.bindings), null, 2)
      : '{}', [outline, revision])
}

function readProtectedSnapshot(result: ProtectedResponse, onSnapshot: NativeTemplateEditorProps['onProtectedSnapshot']) {
  const text = JSON.stringify(result.entries, null, 2)
  const parsed = blazeModelAdapter.parseDocument(result.document)
  if (!parsed.ok) throw new Error(parsed.issues[0]?.message ?? 'Invalid protected document')
  onSnapshot(result.revision, text, JSON.stringify(parsed.model, null, 2))
}

function useProtectedSnapshot(props: NativeTemplateEditorProps, mode: NativeTemplateMode, protectedDirty: boolean) {
  const { configId, revision, protectedSnapshot, onProtectedSnapshot } = props
  const [protectedLoading, setProtectedLoading] = useState(false)
  const [protectedError, setProtectedError] = useState(false)
  useEffect(() => {
    if (mode !== 'edit' || protectedSnapshot?.revision === revision || protectedDirty) return
    let cancelled = false
    setProtectedLoading(true)
    setProtectedError(false)
    void $fetch<ProtectedResponse>(
      `/api/core-configurations/blazecore/${configId}/protected-json`, { retry: 0 },
    ).then(result => {
      if (!cancelled) readProtectedSnapshot(result, onProtectedSnapshot)
    }).catch(() => {
      if (!cancelled) setProtectedError(true)
    }).finally(() => { if (!cancelled) setProtectedLoading(false) })
    return () => { cancelled = true }
  }, [configId, mode, revision, protectedDirty, protectedSnapshot?.revision, onProtectedSnapshot])
  return { protectedLoading, protectedError }
}

function parseNativeInput(draft: string, mode: NativeTemplateMode) {
  if (mode === 'inspect') return null
  return mode === 'append' ? parsedNativeAdditions(draft) : parsedNativeReplacement(draft)
}

function initialNativeDraft(mode: NativeTemplateMode) {
  return mode === 'append' ? '[]' : '{}'
}

function useNativeValidation(props: NativeTemplateEditorProps, state: State, inventory: NativeRoutingGraph | null) {
  const { mode, draft, template, targetKind, targetName } = state
  const { protectedDraft, protectedSnapshot, draftGraph } = props
  const protectedDirty = mode === 'edit' && protectedSnapshot !== null && protectedDraft !== protectedSnapshot.document
  const dirty = mode !== 'edit' && mode !== 'inspect' && draft.trim() !== initialNativeDraft(mode)
  const parsed = useMemo(() => parseNativeInput(draft, mode), [draft, mode])
  const placeholders = parsed !== null && containsUnresolvedTemplate(parsed)
  const replacementTemplates = NATIVE_REPLACEMENT_TEMPLATES[targetKind]
  const replacementTemplate = replacementTemplates.includes(template) ? template : replacementTemplates[0]
  const validReplacement = mode !== 'replace' || (!Array.isArray(parsed) && nativeReplacementIdentityMatches(parsed, targetKind, targetName))
  const visibleInventory = draftGraph ?? inventory
  const protectedEntries = useMemo(() => protectedSnapshot ? parseProjection(protectedDraft) : null, [protectedDraft, protectedSnapshot])
  const parsedReady = !!parsed && !placeholders && validReplacement
  return {
    protectedDirty, dirty, parsed, placeholders, replacementTemplate, validReplacement, visibleInventory, protectedEntries,
    canSave: canStageNativeInput(props, state, parsedReady, visibleInventory),
  }
}

function canStageNativeInput(props: NativeTemplateEditorProps, state: State, parsedReady: boolean, inventory: NativeRoutingGraph | null) {
  const { revision, disableStaging, canEdit } = props
  const { mode, pending, targetName, currentRevision } = state
  if (mode === 'inspect' || mode === 'edit' || disableStaging || !canEdit || pending || !parsedReady) return false
  if (revision !== currentRevision.current) return false
  return mode === 'append' || !!targetName && inventory?.revision === revision
}

type Validation = ReturnType<typeof useNativeValidation>

function useNativeDirtyReport(props: NativeTemplateEditorProps, state: State, validation: Validation) {
  const { onDirtyChange, revision, initialTemplate } = props
  const { dirty, protectedDirty } = validation
  const { currentRevision, submitted, setMode, setTemplate, setDraft } = state
  const liveProtectedDirty = useRef(protectedDirty)
  liveProtectedDirty.current = protectedDirty
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  useEffect(() => {
    if (!initialTemplate || submitted.current || liveProtectedDirty.current) return
    setMode('append')
    submitted.current = true
    setTemplate(initialTemplate)
    setDraft(JSON.stringify(addNativeTemplate([], initialTemplate), null, 2))
  }, [initialTemplate, submitted, setMode, setTemplate, setDraft])
  useEffect(() => {
    if (revision !== currentRevision.current && !dirty) currentRevision.current = revision
  }, [revision, dirty, currentRevision])
}

function insertTemplate(props: NativeTemplateEditorProps, state: State, validation: Validation, tr: Text) {
  const { pending, mode, draft, template, setDraft } = state
  const { parsed } = validation
  const { disableStaging, canEdit } = props
    if (pending || disableStaging || !canEdit || mode !== 'append') return
    const values = Array.isArray(parsed) ? parsed : (draft.trim() === '[]' ? [] : null)
    if (!values) { toast.error(tr('nativeInvalidJsonToast')); return }
    const next = addNativeTemplate(values, template)
    if (!next) { toast.error(tr('nativeTooMany')); return }
    setDraft(JSON.stringify(next, null, 2))
  }

function buildReplacementExample(state: State, validation: Validation, tr: Text) {
  const { pending, targetName, targetKind, mode, setDraft } = state
  const { dirty, replacementTemplate } = validation
    if (pending || dirty || !targetName || mode !== 'replace') return
    const example = nativeReplacementExample(targetKind, targetName, replacementTemplate)
    if (!example) { toast.error(tr('nativeWrongSample')); return }
    setDraft(JSON.stringify(example, null, 2))
  }

function discardNativeInput(props: NativeTemplateEditorProps, state: State) {
  const { pending, mode, currentRevision, setDraft } = state
  const { onProtectedDraftChange, protectedSnapshot, revision } = props
    if (pending) return
    if (mode === 'edit') onProtectedDraftChange(protectedSnapshot?.document ?? emptyProjection)
    else setDraft(initialNativeDraft(mode))
    currentRevision.current = revision
  }

function switchNativeMode(props: NativeTemplateEditorProps, state: State, dirty: boolean, next: NativeTemplateMode) {
  const { pending, mode, setMode, setTargetName, setTemplate, setDraft, currentRevision } = state
  const { revision } = props
    if (pending || dirty || mode === next) return
    setMode(next)
    // A staged guarded JSON snapshot survives changing editor sections.
    setTargetName('')
    setTemplate('wireguard-server')
    setDraft(initialNativeDraft(next))
    currentRevision.current = revision
  }

function stageChange(state: State, parsed: NonNullable<Validation['parsed']>): BlazeEntryChange | null {
  const { mode, targetName, targetKind } = state
  if (mode === 'append' && Array.isArray(parsed)) {
    return { operation: 'native_entries_append', entries: parsed as Record<string, unknown>[] }
  }
  if (mode === 'replace' && !Array.isArray(parsed) && targetName) {
    return { operation: 'native_entry_replace', kind: targetKind, name: targetName, entry: parsed as Record<string, unknown> }
  }
  return null
}

async function saveNativeInput(props: NativeTemplateEditorProps, state: State, validation: Validation, tr: Text) {
  const { canSave, parsed } = validation
  if (!canSave || !parsed) return
  state.setConfirm(false)
  state.setPending(true)
  try {
    const change = stageChange(state, parsed)
    if (change && await props.onStageEntryChange(change)) {
      state.setDraft(initialNativeDraft(state.mode))
      toast.success(tr('draftStaged'))
    }
  } finally { state.setPending(false) }
}

function nativeActions(props: NativeTemplateEditorProps, state: State, validation: Validation, tr: Text) {
  return {
    insertTemplate: () => insertTemplate(props, state, validation, tr),
    buildReplacementExample: () => buildReplacementExample(state, validation, tr),
    discard: () => discardNativeInput(props, state),
    switchMode: (next: NativeTemplateMode) => switchNativeMode(props, state, validation.dirty, next),
    save: () => saveNativeInput(props, state, validation, tr),
  }
}

export function useBlazeNativeTemplate(props: NativeTemplateEditorProps) {
  const { t } = useTranslation()
  const tr = useCallback((key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values), [t])
  const state = useNativeEditorState(props)
  const { mode, setPending } = state
  const inventory = useNativeInventory(props.configId, props.revision, mode)
  const outline = useNativeOutline(props.configId, props.revision, mode)
  const redactedJson = useRedactedOutline(outline.outline, props.revision)
  const validation = useNativeValidation(props, state, inventory.inventory)
  const snapshot = useProtectedSnapshot(props, mode, validation.protectedDirty)
  const pointer = useIssuePointer(props.issue, props.protectedDraft)
  const files = useNativeProjectionFiles(props, setPending, validation.protectedDirty, tr)
  useNativeDirtyReport(props, state, validation)
  return { ...state, ...inventory, ...outline, redactedJson, ...validation, ...pointer, ...snapshot, ...files, ...nativeActions(props, state, validation, tr), t, tr }
}

export type NativeTemplateEditor = ReturnType<typeof useBlazeNativeTemplate>
