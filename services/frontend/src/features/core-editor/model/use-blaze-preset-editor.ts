
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import { useCoreTlsResourceCatalog, type CoreTlsResource } from '../ui/shared/core-tls-resource-catalog'
import type { NativePresetPlacement } from '../lib/blaze-native-preset-targets'
import { matchNativePresetSlot, matchNativePresetTarget, type NativePresetIntent } from '../lib/native-preset-slots'
import type { BlazePresetBindingChange } from '../lib/blaze-document-draft'
import {
  presetAttachInput, presetPlacementFields, presetTlsTargets, previewMatchesBinding,
  type NativePresetWorkspace, type NativePresetAttachPreview,
} from './blaze-preset-workspace'

export interface NativePresetEditorProps {
  configId: string
  revision: number
  canEdit: boolean
  canCreateBlock: boolean
  documentDirty: boolean
  draftWorkspace: NativePresetWorkspace | null
  onStageBinding: (change: BlazePresetBindingChange) => Promise<boolean>
  onPreviewBinding: (change: Extract<BlazePresetBindingChange, { operation: 'preset_binding_attach' }>) =>
    Promise<NativePresetAttachPreview | null>
  onPendingChange?: (pending: boolean) => void
  initialTargetName?: string | null
  initialFieldPath?: string | null
  initialIntent?: NativePresetIntent | null
}

type Text = (key: string, values?: Record<string, string | number>) => string

function usePresetState() {
  const [selectedId, setSelectedId] = useState('')
  const [tlsTargetPointer, setTlsTargetPointer] = useState('')
  const [tlsPreparing, setTlsPreparing] = useState(false)
  const [pin, setPin] = useState(true)
  const [placement, setPlacement] = useState<NativePresetPlacement>('append')
  const [targetPointer, setTargetPointer] = useState('')
  const [manualPointer, setManualPointer] = useState(false)
  const [unavailableField, setUnavailableField] = useState(false)
  const [preview, setPreview] = useState<NativePresetAttachPreview | null>(null)
  const [detachId, setDetachId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  return {
    selectedId, setSelectedId, tlsTargetPointer, setTlsTargetPointer, tlsPreparing, setTlsPreparing, pin, setPin,
    placement, setPlacement, targetPointer, setTargetPointer, manualPointer, setManualPointer, unavailableField, setUnavailableField,
    preview, setPreview, detachId, setDetachId, pending, setPending, previewLoading, setPreviewLoading,
  }
}

type State = ReturnType<typeof usePresetState>

type WorkspaceState = ReturnType<typeof useWorkspaceState>

function useWorkspaceState() {
  const [savedWorkspace, setSavedWorkspace] = useState<NativePresetWorkspace | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const request = useRef(0)
  return { savedWorkspace, setSavedWorkspace, loading, setLoading, error, setError, request }
}

async function refreshWorkspace(endpoint: string, state: WorkspaceState, setPreview: State['setPreview']) {
  const { request, setLoading, setError, setSavedWorkspace } = state
  const current = ++request.current
  setLoading(true)
  setError(false)
  setPreview(null)
  try {
    const bindings = await $fetch<NativePresetWorkspace>(endpoint, { retry: 0 })
    if (current === request.current) setSavedWorkspace(bindings)
  } catch {
    if (current === request.current) {
      setError(true)
      setSavedWorkspace(null)
    }
  } finally { if (current === request.current) setLoading(false) }
}

function useSavedWorkspace({ configId, revision, draftWorkspace }: NativePresetEditorProps, setPreview: State['setPreview']) {
  const state = useWorkspaceState()
  const { savedWorkspace, loading, error, request } = state
  const stateRef = useRef(state)
  stateRef.current = state
  const endpoint = `/api/core-configurations/blazecore/${configId}/preset-bindings`
  const refresh = useCallback(() => refreshWorkspace(endpoint, stateRef.current, setPreview), [endpoint, setPreview])
  useEffect(() => {
    void refresh()
    return () => { request.current += 1 }
  }, [refresh, revision, request])
  return { workspace: draftWorkspace ?? savedWorkspace, loading, error, refresh }
}

type SavedWorkspace = ReturnType<typeof useSavedWorkspace>

function initialPresetIntent({ initialIntent, initialTargetName, initialFieldPath }: Pick<NativePresetEditorProps, 'initialIntent' | 'initialTargetName' | 'initialFieldPath'>): NativePresetIntent | null {
  if (initialIntent) return initialIntent
  if (initialTargetName && initialFieldPath) return { name: initialTargetName, kind: 'listener', legacyFieldPath: initialFieldPath }
  return null
}

function applyPresetIntent(state: State, workspace: NativePresetWorkspace, intent: NativePresetIntent) {
  const target = matchNativePresetTarget(workspace.targets, intent)
  const slot = target ? matchNativePresetSlot(target, intent) : undefined
  state.setPlacement(slot?.field === 'tls.certificate_pair' ? 'merge' : 'replace')
  if (slot?.field === 'tls.certificate_pair') state.setTlsTargetPointer(slot.pointer)
  state.setTargetPointer(slot?.pointer ?? (target ? target.pointer ?? '/' + target.index : ''))
  state.setUnavailableField(!slot)
  state.setManualPointer(false)
  state.setSelectedId('')
}

function useInitialPresetTarget(props: NativePresetEditorProps, state: State, workspace: NativePresetWorkspace | null) {
  const applied = useRef<string | null>(null)
  const latest = useRef(state)
  latest.current = state
  const { initialIntent, initialTargetName, initialFieldPath } = props
  useEffect(() => {
    if (!workspace) return
    const intent = initialPresetIntent({ initialIntent, initialTargetName, initialFieldPath })
    if (!intent) return
    const fingerprint = JSON.stringify(intent)
    if (applied.current === fingerprint) return
    applied.current = fingerprint
    applyPresetIntent(latest.current, workspace, intent)
  }, [workspace, initialIntent, initialTargetName, initialFieldPath])
}

function usePendingReport({ onPendingChange }: NativePresetEditorProps, { pending, tlsPreparing }: State) {
  useEffect(() => { onPendingChange?.(pending || tlsPreparing)
    return () => { onPendingChange?.(false) }
  }, [pending, tlsPreparing, onPendingChange])
}

function presetSelection(props: NativePresetEditorProps, state: State, saved: SavedWorkspace) {
  const { workspace, loading, error } = saved
  const { placement, targetPointer, tlsTargetPointer, pending, previewLoading, tlsPreparing } = state
  const { revision, draftWorkspace, canEdit, canCreateBlock, documentDirty } = props
  const fields = presetPlacementFields(workspace, placement, targetPointer)
  const tls = presetTlsTargets(workspace, tlsTargetPointer)
  const serverStale = !workspace || workspace.revision !== revision
  const workspaceReady = !!draftWorkspace || (!loading && !error)
  const canMutate = canEdit && !serverStale && workspaceReady && !pending && !previewLoading && !tlsPreparing
  const selected = workspace?.candidates.find(candidate => candidate.id === state.selectedId)
  const attached = workspace?.bindings.find(binding => binding.block_id === state.detachId)
  const selectedCompatible = isSelectedCompatible(selected, state, fields)
  const validField = fields.pointerReady && (!fields.isOverlay || state.manualPointer || !!fields.matchedSlot)
  return {
    ...fields, ...tls, serverStale, workspaceReady, canMutate, selected, attached, selectedCompatible,
    canPrepare: canMutate && selectedCompatible && validField,
    canPrepareTlsBlock: canMutate && canCreateBlock && !documentDirty,
  }
}

function isSelectedCompatible(selected: NativePresetWorkspace['candidates'][number] | undefined, state: State, fields: ReturnType<typeof presetPlacementFields>) {
  return !!selected && !fields.boundPointer && !state.unavailableField && fields.compatibleCandidates.some(candidate => candidate.id === selected.id)
}

type Selection = ReturnType<typeof presetSelection>
type Commands = { state: State; props: NativePresetEditorProps; selection: Selection; refresh: SavedWorkspace['refresh']; tr: Text }

function choosePreparedTls(state: State, pointer: string, blockId: string) {
  state.setPlacement('merge')
  state.setTargetPointer(pointer)
  state.setTlsTargetPointer(pointer)
  state.setSelectedId(blockId)
  state.setManualPointer(false)
  state.setUnavailableField(false)
  state.setPin(true)
}

async function prepareTlsPair({ selection, state, refresh, tr }: Commands, resource: CoreTlsResource) {
  const { canPrepareTlsBlock, tlsTargetSlot, tlsAlreadyBound } = selection
  if (!canPrepareTlsBlock || !tlsTargetSlot || tlsAlreadyBound) return
  state.setTlsPreparing(true)
  state.setPreview(null)
  try {
    const block = await $fetch<{ id: string; revision: number }>(
      `/api/composable-presets/tls/${encodeURIComponent(resource.id)}/blazecore-pair`,
      { method: 'POST' },
    )
    await refresh()
    choosePreparedTls(state, tlsTargetSlot.pointer, block.id)
    toast.success(tr('tlsPairReady'))
  } catch (reason) {
    toast.error((reason as { status?: number }).status === 409 ? tr('presetConflict') : tr('tlsPairFailed'))
  } finally { state.setTlsPreparing(false) }
}

async function prepareBinding({ selection, state, props }: Commands) {
  const { selected, canPrepare } = selection
  if (!selected || !canPrepare) return
  state.setPreviewLoading(true)
  state.setPreview(null)
  try {
    const result = await props.onPreviewBinding(presetAttachInput(selected, state.pin, state.placement, state.targetPointer))
    if (result) state.setPreview(result)
  } finally { state.setPreviewLoading(false) }
}

async function attachBinding({ selection, state, props, tr }: Commands) {
  const { selected, canPrepare } = selection
  if (!state.preview || !selected || !canPrepare) return
  const input = presetAttachInput(selected, state.pin, state.placement, state.targetPointer)
  if (!previewMatchesBinding(state.preview, props.revision, input)) return
  state.setPending(true)
  try {
    if (await props.onStageBinding(input)) {
      toast.success(tr('draftStaged'))
      state.setPreview(null)
      state.setSelectedId('')
    }
  } finally { state.setPending(false) }
}

async function detachBinding({ selection, state, props, tr }: Commands) {
  const { attached, canMutate } = selection
  if (!attached || !canMutate) return
  state.setPending(true)
  try {
    if (await props.onStageBinding({ operation: 'preset_binding_detach', block_id: attached.block_id })) {
      toast.success(tr('draftStaged'))
      state.setDetachId(null)
    }
  } finally { state.setPending(false) }
}

function usePresetTlsResources() {
  const { resources: certificates, loading: tlsLoading, error: tlsError,
    refresh: refreshTls } = useCoreTlsResourceCatalog()
  return { certificates, tlsLoading, tlsError, refreshTls }
}

export function useBlazePresetEditor(props: NativePresetEditorProps) {
  const { t } = useTranslation()
  const tx = (key: string) => t(`nodes.presets.blocks.${key}`)
  const tr = (key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values)
  const state = usePresetState()
  const saved = useSavedWorkspace(props, state.setPreview)
  const tlsResources = usePresetTlsResources()
  const selection = presetSelection(props, state, saved)
  const context = { props, state, selection, refresh: saved.refresh, tr }
  useInitialPresetTarget(props, state, saved.workspace)
  usePendingReport(props, state)
  return {
    ...state, ...saved, ...tlsResources, ...selection, t, tr, tx,
    prepareTlsPair: (resource: CoreTlsResource) => prepareTlsPair(context, resource),
    prepare: () => prepareBinding(context), attach: () => attachBinding(context), detach: () => detachBinding(context),
  }
}

export type NativePresetEditor = ReturnType<typeof useBlazePresetEditor>
