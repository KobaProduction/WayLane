import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { coreConfigurationDocumentUrl, invalidateConfigurations } from '@/entities/core-config'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { canCreateCoreDocument, useAdmin, hasPermission, isOwner } from '@/entities/administrator'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import type { JsonValue } from '@waylane/xray-config-kit'
import { CORE_EDITOR_ADAPTERS } from '../../lib/core-editor-adapters'
import type { BlazeCoreSection } from '../../lib/core-section-nav'
import { EMPTY_BLAZE_DOCUMENT_CHANGES, blazeEditorDocumentPayload, hasBlazeDocumentChanges,
  stageBlazeAntiDpi, stageBlazeDns, stageBlazeRule, stageBlazeEgress, stageBlazeEntry, stageBlazeGroup, stageBlazeInbound,
  stageBlazePresetBinding, stageBlazeRoute, stageBlazeJson,
  type BlazeAntiDpiChange, type BlazeDnsChange, type BlazeRuleChange, type BlazeDocumentChanges, type BlazeEgressChange, type BlazeEntryChange,
  type BlazeGroupChange, type BlazeInboundChange, type BlazeNativeEntryChange,
  type BlazePresetBindingChange, type BlazeRouteChange } from '../../lib/blaze-document-draft'
import { useEditorUndo } from '../use-editor-undo'
import { blazePresetQuery, blazeSectionQuery, type BlazePresetIntent } from './blaze-route-query'
import type { NativePresetWorkspace, NativePresetAttachPreview } from '../blaze-preset-workspace'
import type { NativeDnsSnapshot, NativeRulesSnapshot, NativeAntiDpiOverview, NativeInboundSnapshot, NativeRoutingGraph } from './runtime-snapshots'
import { canReplaceBlazeDraft, isDocumentRevisionMismatch } from '../revision-conflict'

type Saved = {
  id: string
  name: string
  revision: number
  editor_format?: 'json-v1' | 'unsupported'
  native_summary: { listener_count?: number; names?: string[] }
}

type DocumentPreview = {
  native_summary: Saved['native_summary']
  revision: number
  base_document: JsonValue
  document: JsonValue
  inbounds: NativeInboundSnapshot
  routing_graph: NativeRoutingGraph
  anti_dpi: NativeAntiDpiOverview
  dns: NativeDnsSnapshot
  routing_rules: NativeRulesSnapshot
  preset_bindings: NativePresetWorkspace
}

const BLAZE_CORE_SECTION_NAV = CORE_EDITOR_ADAPTERS.blazecore.sections

/** BlazeCore uses its native encrypted graph; this page reuses the shared editor shell, not Xray JSON conversion. */
export interface BlazeCoreEditorAdapterProps {
  renderAssignments?: (state: {
    url: string
    saved: { revision: number; name: string }
    canApply: boolean
    navigationDirty: boolean
    savingDocument: boolean
    loading: boolean
    onPendingChange: (pending: boolean) => void
  }) => ReactNode
}


function useBlazeAddress(coreId: string) {
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const creating = coreId === 'new'
  const canEdit = creating ? canCreateCoreDocument(admin) : hasPermission(admin, 'cores', 'update')
  const canCreateBlock = hasPermission(admin, 'cores', 'create')
  const canReadNodes = !creating && hasPermission(admin, 'nodes', 'read')
  const [params, setParams] = useSearchParams()
  const tab = BLAZE_CORE_SECTION_NAV.some(item => item.id === params.get('tab') && (item.id !== 'assignments' || canReadNodes || (!creating && canEdit)))
    ? params.get('tab') as BlazeCoreSection : 'inbounds'
  const canApply = hasPermission(admin, 'nodes', 'update_core') && hasPermission(admin, 'cores', 'read')
  const url = `/api/core-configurations/blazecore/${coreId}`
  return { owner: isOwner(admin), coreId, navigate, t, tr, creating, canEdit, canCreateBlock, canReadNodes, canApply, params, setParams, tab, url }
}

function useSavedBlazeState() {
  const [saved, setSaved] = useState<Saved | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<'failed' | 'unsupported-document' | null>(null)
  const [editorDirty, setEditorDirty] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [savingDocument, setSavingDocument] = useState(false)
  const [changes, setChanges] = useState<BlazeDocumentChanges>(EMPTY_BLAZE_DOCUMENT_CHANGES)
  const [visualPreview, setVisualPreview] = useState<DocumentPreview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const nameTouched = useRef(false)
  const [applying, setApplying] = useState(false)
  const [revisionConflict, setRevisionConflict] = useState(false)
  return {
    saved, setSaved, loading, setLoading, loadError, setLoadError, editorDirty, setEditorDirty, nameDraft, setNameDraft,
    savingDocument, setSavingDocument, changes, setChanges, visualPreview, setVisualPreview, previewing, setPreviewing,
    nameTouched, applying, setApplying, revisionConflict, setRevisionConflict,
  }
}

type BlazeData = ReturnType<typeof useSavedBlazeState>
type BlazeAddress = ReturnType<typeof useBlazeAddress>
type BlazeDomain = BlazeData & BlazeAddress & ReturnType<typeof documentStatus>

function documentStatus(state: BlazeData) {
  const { saved, nameDraft, changes, editorDirty, previewing } = state
  const stagedDirty = hasBlazeDocumentChanges(changes)
  const nameDirty = saved !== null && nameDraft !== saved.name
  const dirty = nameDirty || stagedDirty
  const navigationDirty = dirty || editorDirty || previewing
  return { stagedDirty, nameDirty, dirty, navigationDirty }
}

function receiveBlazeDocument(state: BlazeDomain, next: Saved) {
  const { setLoadError, setSaved, setVisualPreview, nameTouched, setNameDraft } = state
  setVisualPreview(null)
  if (next.editor_format !== 'json-v1') {
    setSaved(null)
    setLoadError('unsupported-document')
    return
  }
  setSaved(next)
  if (!nameTouched.current) setNameDraft(next.name)
}

async function loadBlazeDocument(state: BlazeDomain) {
  const { coreId, url, setLoading, setLoadError } = state
  setLoading(true)
  setLoadError(null)
  try {
    const next = await $fetch<Saved>(url)
    if (next?.id !== coreId) throw new Error('Saved BlazeCore configuration does not match the requested ID')
    receiveBlazeDocument(state, next)
  } catch {
    setLoadError('failed')
  } finally { setLoading(false) }
}

function useBlazeDocumentLoader(state: BlazeDomain) {
  const { url, creating, saved, savingDocument, navigationDirty, navigate } = state
  const initialLoad = useCallback(() => loadBlazeDocument(state), [url])
  useEffect(() => { void initialLoad() }, [initialLoad])
  const load = async () => {
    if (!navigationDirty && !savingDocument && !state.loading && !state.revisionConflict) await initialLoad()
  }
  useEffect(() => {
    if (creating && saved && saved.id !== 'new' && !savingDocument && !navigationDirty) {
      void navigate(coreConfigurationDocumentUrl(saved.id, 'blazecore'), { replace: true })
    }
  }, [creating, saved, savingDocument, navigationDirty, navigate])
  return load
}

function useBlazeHistory(state: BlazeDomain) {
  const { changes, nameDraft, visualPreview, saved, setChanges, setNameDraft, nameTouched, setVisualPreview,
    editorDirty, previewing, savingDocument, loading, applying } = state
  const undoState = useMemo(() => ({ changes, nameDraft, visualPreview }), [changes, nameDraft, visualPreview])
  const history = useEditorUndo(undoState, saved, snapshot => {
    setChanges(snapshot.changes)
    setNameDraft(snapshot.nameDraft)
    nameTouched.current = snapshot.nameDraft !== saved?.name
    setVisualPreview(snapshot.visualPreview)
  }, editorDirty || previewing || savingDocument || loading || applying)
  return history
}

function applyVisualPreview(state: BlazeDomain, preview: DocumentPreview, nextChanges: BlazeDocumentChanges) {
  state.setChanges(nextChanges)
  state.setVisualPreview(preview)
}

type PreviewChanges = (next: BlazeDocumentChanges, failureKey?: string) => Promise<boolean>
const errorStatus = (reason: unknown) => (reason as { status?: number }).status

function handleBlazePreviewFailure(state: BlazeDomain, reason: unknown, failureKey: string): false {
  if (isDocumentRevisionMismatch(reason)) state.setRevisionConflict(true)
  toast.error(state.tr(visualPreviewError(reason, failureKey)))
  return false
}

async function previewBlazeChanges(state: BlazeDomain, nextChanges: BlazeDocumentChanges, failureKey: string): Promise<boolean> {
  const { saved, canEdit, previewing, url, setPreviewing } = state
  if (!saved || !canEdit || previewing || state.revisionConflict) return false
  setPreviewing(true)
  try {
    const preview = await $fetch<DocumentPreview>(url + '/editor-document/preview', {
      method: 'POST',
      body: blazeEditorDocumentPayload(saved.revision, null, nextChanges),
    })
    applyVisualPreview(state, preview, nextChanges)
    return true
  } catch (reason) {
    return handleBlazePreviewFailure(state, reason, failureKey)
  } finally { setPreviewing(false) }
}

function visualPreviewError(reason: unknown, key: string) {
  const status = errorStatus(reason)
  if (status === 409) return 'nativeConflict'
  return status === 422 ? key : 'nativeError'
}

function useNativeBlazePreview(state: BlazeDomain) {
  const { saved, canEdit, previewing, url, tr, revisionConflict } = state
  return useCallback((next: BlazeDocumentChanges, key = 'nativeError') => previewBlazeChanges(state, next, key),
    [saved, canEdit, previewing, url, tr, revisionConflict])
}

type PresetAttachment = Extract<BlazePresetBindingChange, { operation: 'preset_binding_attach' }>

function reportPresetAttachmentFailure(state: BlazeDomain, reason: unknown): null {
  if (isDocumentRevisionMismatch(reason)) state.setRevisionConflict(true)
  toast.error(state.tr(errorStatus(reason) === 409 ? 'presetConflict' : 'presetPreviewRejected'))
  return null
}

async function fetchPresetAttachment(state: BlazeDomain, change: PresetAttachment): Promise<NativePresetAttachPreview | null> {
  const { saved, canEdit, previewing, url, changes, setPreviewing } = state
  if (!saved || !canEdit || previewing || state.revisionConflict) return null
  setPreviewing(true)
  try {
    const result = await $fetch<{ preset_preview: NativePresetAttachPreview | null }>(
      url + '/editor-document/preview', {
        method: 'POST',
        body: blazeEditorDocumentPayload(saved.revision, null,
          stageBlazePresetBinding(changes, change)),
      })
    return result.preset_preview
  } catch (reason) {
    return reportPresetAttachmentFailure(state, reason)
  } finally { setPreviewing(false) }
}

function blazeRouteCommands(state: BlazeDomain) {
  const { setParams, canEdit, previewing, editorDirty, applying } = state
  function changeTab(next: string) {
    setParams(previous => blazeSectionQuery(previous, next))
  }

  function openPreset(intent: BlazePresetIntent) {
    if (!canEdit || previewing || editorDirty || applying) return
    setParams(previous => blazePresetQuery(previous, intent))
  }

  return { changeTab, openPreset }
}

function blazeDiscardCommand(state: BlazeDomain) {
  const { saved, savingDocument, previewing, editorDirty, setNameDraft, nameTouched, setChanges, setVisualPreview } = state
  if (!saved || savingDocument || previewing || editorDirty) return undefined
  return () => {
    setNameDraft(saved.name)
    nameTouched.current = false
    setChanges(EMPTY_BLAZE_DOCUMENT_CHANGES)
    setVisualPreview(null)
  }
}

function replaceBlazeDraft(state: BlazeDomain, updated: Saved) {
  const { nameTouched, setChanges, setVisualPreview, setSaved, setNameDraft, setRevisionConflict } = state
  nameTouched.current = false
  setChanges(EMPTY_BLAZE_DOCUMENT_CHANGES)
  setVisualPreview(null)
  setSaved(updated)
  setNameDraft(updated.name)
  setRevisionConflict(false)
}

async function replaceConflictedBlazeDraft(state: BlazeDomain): Promise<boolean> {
  const { saved, revisionConflict, canEdit, loading, savingDocument, applying, url, tr, setLoading } = state
  if (!saved || !revisionConflict || !canEdit || loading || savingDocument || applying) return false
  setLoading(true)
  try {
    const current = await $fetch<Saved>(url, { retry: 0 })
    if (!canReplaceBlazeDraft(saved, current)) throw Error('Expected a newer revision of the same editor document')
    replaceBlazeDraft(state, current)
    return true
  } catch {
    toast.error(tr('reloadConflictFailed'))
    return false
  } finally { setLoading(false) }
}

function saveBlazeRequest(state: BlazeDomain, saved: Saved) {
  const { creating, url, nameDirty, nameDraft, changes } = state
  return $fetch<Saved>(url + '/editor-document', {
    method: creating ? 'POST' : 'PUT', retry: 0,
    body: blazeEditorDocumentPayload(saved.revision, nameDirty ? nameDraft.trim() : null, changes),
  })
}

async function saveBlazeDocument(state: BlazeDomain, cache: QueryClient) {
  const { saved, dirty, canEdit, editorDirty, savingDocument, previewing, applying, setSavingDocument, tr } = state
  if (!saved || !dirty || !canEdit || state.revisionConflict || editorDirty || savingDocument || previewing || applying) return
  if (!state.nameDraft.trim()) { toast.error(tr('pageNameRequired')); return }
  setSavingDocument(true)
  try {
    const updated = await saveBlazeRequest(state, saved)
    replaceBlazeDraft(state, { ...saved, ...updated })
    void invalidateConfigurations(cache)
    toast.success(tr('documentSaved'))
  } catch (reason) {
    const stale = isDocumentRevisionMismatch(reason)
    if (stale) state.setRevisionConflict(true)
    toast.error(tr(stale ? 'nativeConflict' : 'nativeError'))
  } finally { setSavingDocument(false) }
}

function openBlazeHistoryVersion(state: BlazeDomain, preview: PreviewChanges, select: (next: string) => void) {
  return async (revision: number, draft: { name: string }) => {
    const next = stageBlazeEntry(EMPTY_BLAZE_DOCUMENT_CHANGES, { operation: 'restore_document', revision })
    if (!await preview(next)) throw Error('Unavailable revision')
    state.nameTouched.current = true
    state.setNameDraft(draft.name)
    select('advanced')
  }
}

function useBlazeSessionCommands(state: BlazeDomain, preview: PreviewChanges) {
  const cache = useQueryClient()
  const routes = blazeRouteCommands(state)
  function selectTab(next: string) {
    if (state.editorDirty || state.savingDocument || state.previewing || state.applying || next === state.tab) return
    routes.changeTab(next)
  }
  return { ...routes, selectTab,
    saveDocument: () => saveBlazeDocument(state, cache), discardDocument: blazeDiscardCommand(state),
    restoreVersion: openBlazeHistoryVersion(state, preview, selectTab),
    replaceConflictedDraft: () => replaceConflictedBlazeDraft(state) }
}

function useBlazeNetworkStages(changes: BlazeDocumentChanges, previewDocumentChanges: PreviewChanges) {
  const stageInbound = useCallback((change: BlazeInboundChange) =>
    previewDocumentChanges(stageBlazeInbound(changes, change)), [previewDocumentChanges, changes])
  const stageRoute = useCallback((change: BlazeRouteChange, savedChoice: string) => {
    // A listener created in the current Draft is not yet in the server routing
    // snapshot. Use the typed constructor's real initial destination, so
    // reverting a staged link clears its pending operation.
    const created = changes.inbounds.find(item => item.name === change.name && (
      item.operation === 'local_proxy_create' || item.operation === 'xhttp_create' ||
      item.operation === 'reality_create' || item.operation === 'wireguard_create'
    ))
    const baseline = created ? created.operation === 'wireguard_create' ? '' : 'direct' : savedChoice
    return previewDocumentChanges(stageBlazeRoute(changes, change, baseline))
  }, [previewDocumentChanges, changes])
  const stageGroup = useCallback((change: BlazeGroupChange, savedPolicy: { strategy: string; default: string | null }) =>
    previewDocumentChanges(stageBlazeGroup(changes, change, savedPolicy)), [previewDocumentChanges, changes])
  return { stageInbound, stageRoute, stageGroup }
}

function useBlazeEntryStages(state: BlazeDomain, previewDocumentChanges: PreviewChanges) {
  const { changes, canEdit, previewing, editorDirty, savingDocument } = state
  const stageBulkRemove = (kind: 'listener' | 'group', names: string[]) => {
    if (!names.length || !canEdit || previewing || editorDirty || savingDocument) return
    const next = names.reduce((draft, name) =>
      stageBlazeEntry(draft, { operation: 'native_entry_remove', kind, name }), changes)
    void previewDocumentChanges(next, 'nativeEntryRemoveBlocked')
  }
  const stageEntryRemove = useCallback((change: BlazeNativeEntryChange) =>
    previewDocumentChanges(stageBlazeEntry(changes, change), 'nativeEntryRemoveBlocked'), [previewDocumentChanges, changes])
  const stageEntryChange = useCallback((change: BlazeEntryChange) =>
    previewDocumentChanges(stageBlazeEntry(changes, change)), [previewDocumentChanges, changes])
  const stageEgress = useCallback((change: BlazeEgressChange) =>
    previewDocumentChanges(stageBlazeEgress(changes, change)), [previewDocumentChanges, changes])
  return { stageBulkRemove, stageEntryRemove, stageEntryChange, stageEgress }
}

function useBlazePolicyStages(state: BlazeDomain, previewDocumentChanges: PreviewChanges) {
  const { changes, saved, canEdit, previewing, url, tr, revisionConflict } = state
  const stageRule = useCallback((change: BlazeRuleChange) =>
    previewDocumentChanges(stageBlazeRule(changes, change)), [previewDocumentChanges, changes])
  const stageDns = useCallback((change: BlazeDnsChange) =>
    previewDocumentChanges(stageBlazeDns(changes, change)), [previewDocumentChanges, changes])
  const stageAntiDpi = useCallback((change: BlazeAntiDpiChange) =>
    previewDocumentChanges(stageBlazeAntiDpi(changes, change), 'antiDpiFailed'), [previewDocumentChanges, changes])
  const stagePresetBinding = useCallback((change: BlazePresetBindingChange) =>
    previewDocumentChanges(stageBlazePresetBinding(changes, change), 'presetPreviewRejected'), [previewDocumentChanges, changes])
  const previewPresetBinding = useCallback((change: PresetAttachment) => fetchPresetAttachment(state, change),
    [saved, canEdit, previewing, url, changes, tr, revisionConflict])
  return { stageRule, stageDns, stageAntiDpi, stagePresetBinding, previewPresetBinding }
}

export function useBlazeEditorState(coreId: string, renderAssignments: BlazeCoreEditorAdapterProps['renderAssignments']) {
  const address = useBlazeAddress(coreId)
  const data = useSavedBlazeState()
  const state = { ...address, ...data, ...documentStatus(data) }
  const load = useBlazeDocumentLoader(state)
  const history = useBlazeHistory(state)
  const preview = useNativeBlazePreview(state)
  const commands = useBlazeSessionCommands(state, preview)
  const network = useBlazeNetworkStages(state.changes, preview)
  const entries = useBlazeEntryStages(state, preview)
  const policy = useBlazePolicyStages(state, preview)
  const stageJson = (document: Record<string, unknown>) =>
    preview(stageBlazeJson(state.changes, document, state.creating, state.owner), 'jsonInvalid')
  return { ...state, ...commands, ...network, ...entries, ...policy, renderAssignments, history, load, stageJson }
}
