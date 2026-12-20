import { coreConfigurationDocumentUrl } from '@/entities/core-config'
import { useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useAdmin, hasPermission } from '@/entities/administrator'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import type { JsonValue } from '@waylane/xray-config-kit'
import type { NativeTemplateType } from '@/entities/core-config'
import { emptyProjection, parseProjection } from '../../lib/blaze-protected-file'
import { CORE_EDITOR_ADAPTERS } from '../../lib/core-editor-adapters'
import type { BlazeCoreSection } from '../../lib/core-section-nav'
import { EMPTY_BLAZE_DOCUMENT_CHANGES, blazeEditorDocumentPayload, hasBlazeDocumentChanges,
  stageBlazeAntiDpi, stageBlazeDns, stageBlazeRule, stageBlazeEgress, stageBlazeEntry, stageBlazeGroup, stageBlazeInbound,
  stageBlazePresetBinding, stageBlazeRoute,
  type BlazeAntiDpiChange, type BlazeDnsChange, type BlazeRuleChange, type BlazeDocumentChanges, type BlazeEgressChange, type BlazeEntryChange,
  type BlazeGroupChange, type BlazeInboundChange, type BlazeNativeEntryChange,
  type BlazePresetBindingChange, type BlazeRouteChange } from '../../lib/blaze-document-draft'
import { useEditorUndo } from '../use-editor-undo'
import { useBlazeCommands } from '../blaze-editor-commands'
import { blazePresetQuery, blazeSectionQuery, type BlazePresetIntent } from './blaze-route-query'
import type { NativePresetWorkspace, NativePresetAttachPreview } from '../blaze-preset-workspace'
import type { NativeDnsSnapshot, NativeRulesSnapshot, NativeAntiDpiOverview, NativeInboundSnapshot, NativeRoutingGraph } from './runtime-snapshots'
import { canReplaceBlazeDraft, isBlazeRevisionMismatch } from './revision-conflict'

type Saved = {
  xray_compatible?: boolean
  id: string
  name: string
  revision: number
  editor_format?: 'json-v1' | 'unsupported'
  native_summary: { listener_count?: number; names?: string[] }
}

type DocumentPreview = {
  xray_compatible?: boolean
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

export const BLAZE_CORE_SECTION_NAV = CORE_EDITOR_ADAPTERS.blazecore.sections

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
  const canEdit = hasPermission(admin, 'cores', 'update') && (!creating || hasPermission(admin, 'cores', 'create'))
  const canCreateBlock = hasPermission(admin, 'cores', 'create')
  const canReadNodes = !creating && hasPermission(admin, 'nodes', 'read')
  const [params, setParams] = useSearchParams()
  const tab = BLAZE_CORE_SECTION_NAV.some(item => item.id === params.get('tab') && (item.id !== 'assignments' || canReadNodes))
    ? params.get('tab') as BlazeCoreSection : 'inbounds'
  const canApply = hasPermission(admin, 'nodes', 'update_core') && hasPermission(admin, 'cores', 'read')
  const url = `/api/core-configurations/blazecore/${coreId}`
  return { coreId, navigate, t, tr, creating, canEdit, canCreateBlock, canReadNodes, canApply, params, setParams, tab, url }
}

function useSectionMemory(tab: BlazeCoreSection) {
  const lastVisualTab = useRef<BlazeCoreSection>('inbounds')
  useEffect(() => { if (tab !== 'advanced') lastVisualTab.current = tab }, [tab])
  const [visitedAssignments, setVisitedAssignments] = useState(false)
  useEffect(() => {
    if (tab === 'assignments') setVisitedAssignments(true)
  }, [tab])
  return { lastVisualTab, visitedAssignments }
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

function useProtectedBlazeState() {
  const [protectedOriginal, setProtectedOriginal] = useState<{ revision: number; text: string; document: string } | null>(null)
  const [protectedBase, setProtectedBase] = useState<{ revision: number; text: string; document: string } | null>(null)
  const [protectedDraft, setProtectedDraft] = useState(() => emptyProjection)
  const protectedText = protectedBase?.document ?? emptyProjection
  const protectedJsonDirty = protectedBase !== null && protectedDraft !== protectedText
  const protectedEntries = useMemo(() => protectedJsonDirty
    ? parseProjection(protectedDraft) : null, [protectedJsonDirty, protectedDraft, protectedBase])
  const [showDiff, setShowDiff] = useState(false)
  const [checked, setChecked] = useState<{ entries: typeof protectedEntries; preview: DocumentPreview } | null>(null)
  const [issue, setIssue] = useState<{ pointer: string } | null>(null)
  return { protectedOriginal, setProtectedOriginal, protectedBase, setProtectedBase, protectedDraft, setProtectedDraft,
    protectedText, protectedJsonDirty, protectedEntries, showDiff, setShowDiff, checked, setChecked, issue, setIssue }
}

type BlazeData = ReturnType<typeof useSavedBlazeState> & ReturnType<typeof useProtectedBlazeState>
type BlazeAddress = ReturnType<typeof useBlazeAddress>
type BlazeDomain = BlazeData & BlazeAddress & ReturnType<typeof documentStatus>

function documentStatus(state: BlazeData) {
  const { saved, nameDraft, changes, editorDirty, previewing, protectedEntries, checked, protectedJsonDirty } = state
  const verified = protectedEntries && checked?.entries === protectedEntries && checked.preview.revision === saved?.revision
    ? checked.preview : null
  const stagedDirty = hasBlazeDocumentChanges(changes)
  const nameDirty = saved !== null && nameDraft !== saved.name
  const dirty = nameDirty || stagedDirty || protectedJsonDirty
  const navigationDirty = dirty || editorDirty || previewing
  return { stagedDirty, nameDirty, dirty, navigationDirty, verified }
}

function receiveBlazeDocument(state: BlazeDomain, next: Saved) {
  const { setLoadError, setSaved, setProtectedOriginal, setProtectedBase, setVisualPreview, nameTouched, setNameDraft } = state
  setVisualPreview(null)
  if (next.editor_format !== 'json-v1') {
    setSaved(null)
    setProtectedOriginal(null)
    setProtectedBase(null)
    setLoadError('unsupported-document')
    return
  }
  setSaved(next)
  setProtectedOriginal(previous => previous?.revision === next.revision ? previous : null)
  setProtectedBase(previous => previous?.revision === next.revision ? previous : null)
  if (!nameTouched.current) setNameDraft(next.name)
}

async function loadBlazeDocument(state: BlazeDomain) {
  const { coreId, url, setLoading, setLoadError } = state
  setLoading(true)
  setLoadError(null)
  try {
    const next = await $fetch<Saved>(url, { query: { compatibility: true } })
    if (next?.id !== coreId) throw new Error('Saved BlazeCore configuration does not match the requested ID')
    receiveBlazeDocument(state, next)
  } catch {
    setLoadError('failed')
  } finally { setLoading(false) }
}

function useBlazeDocumentLoader(state: BlazeDomain) {
  const { url, creating, saved, savingDocument, navigationDirty, navigate } = state
  const load = useCallback(() => loadBlazeDocument(state), [url])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (creating && saved && saved.id !== 'new' && !savingDocument && !navigationDirty) {
      void navigate(coreConfigurationDocumentUrl(saved.id, 'blazecore'), { replace: true })
    }
  }, [creating, saved, savingDocument, navigationDirty, navigate])
  return load
}

function useBlazeHistory(state: BlazeDomain) {
  const { changes, nameDraft, visualPreview, stagedDirty, protectedBase, saved, setChanges, setNameDraft,
    nameTouched, setVisualPreview, protectedOriginal, setProtectedBase, setProtectedDraft, setChecked,
    navigationDirty, editorDirty, protectedJsonDirty, previewing, savingDocument, loading, applying } = state
  const undoState = useMemo(() => ({ changes, nameDraft, visualPreview, protectedBase: stagedDirty ? protectedBase : null }),
    [changes, nameDraft, visualPreview, stagedDirty, protectedBase])
  const history = useEditorUndo(undoState, saved, snapshot => {
    setChanges(snapshot.changes)
    setNameDraft(snapshot.nameDraft)
    nameTouched.current = snapshot.nameDraft !== saved?.name
    setVisualPreview(snapshot.visualPreview)
    const base = snapshot.protectedBase ?? protectedOriginal
    setProtectedBase(base)
    setProtectedDraft(base?.document ?? emptyProjection)
    setChecked(null)
  }, navigationDirty && (editorDirty || protectedJsonDirty || previewing) || savingDocument || loading || applying)
  return history
}

function applyVisualPreview(state: BlazeDomain, preview: DocumentPreview, nextChanges: BlazeDocumentChanges) {
  const { setChanges, setProtectedOriginal, setProtectedBase, setProtectedDraft, setVisualPreview } = state
  const baseText = JSON.stringify(preview.base_document, null, 2)
  const draftText = JSON.stringify(preview.document, null, 2)
  setChanges(nextChanges)
  setProtectedOriginal(previous => previous?.revision === preview.revision
    ? previous : { revision: preview.revision, text: baseText, document: baseText })
  setProtectedBase({ revision: preview.revision, text: draftText, document: draftText })
  setProtectedDraft(draftText)
  setVisualPreview(preview)
}

type PreviewChanges = (next: BlazeDocumentChanges, failureKey?: string) => Promise<boolean>
const errorStatus = (reason: unknown) => (reason as { status?: number }).status

function handleBlazePreviewFailure(state: BlazeDomain, reason: unknown, failureKey: string): false {
  if (isBlazeRevisionMismatch(reason)) state.setRevisionConflict(true)
  toast.error(state.tr(visualPreviewError(reason, failureKey)))
  return false
}

async function previewBlazeChanges(state: BlazeDomain, nextChanges: BlazeDocumentChanges, failureKey: string): Promise<boolean> {
  const { saved, canEdit, previewing, protectedJsonDirty, tr, url, setPreviewing } = state
  if (!saved || !canEdit || previewing || state.revisionConflict) return false
  if (protectedJsonDirty) {
    toast.error(tr('draftJsonConflict'))
    return false
  }
  setPreviewing(true)
  try {
    const preview = await $fetch<DocumentPreview>(url + '/editor-document/preview', {
      method: 'POST',
      body: blazeEditorDocumentPayload(saved.revision, null, nextChanges, null),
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
  const { saved, canEdit, previewing, protectedJsonDirty, url, tr, revisionConflict } = state
  return useCallback((next: BlazeDocumentChanges, key = 'nativeError') => previewBlazeChanges(state, next, key),
    [saved, canEdit, previewing, protectedJsonDirty, url, tr, revisionConflict])
}

type PresetAttachment = Extract<BlazePresetBindingChange, { operation: 'preset_binding_attach' }>

function reportPresetAttachmentFailure(state: BlazeDomain, reason: unknown): null {
  if (isBlazeRevisionMismatch(reason)) state.setRevisionConflict(true)
  toast.error(state.tr(errorStatus(reason) === 409 ? 'presetConflict' : 'presetPreviewRejected'))
  return null
}

async function fetchPresetAttachment(state: BlazeDomain, change: PresetAttachment): Promise<NativePresetAttachPreview | null> {
  const { saved, canEdit, previewing, protectedJsonDirty, url, changes, setPreviewing } = state
  if (!saved || !canEdit || previewing || protectedJsonDirty || state.revisionConflict) return null
  setPreviewing(true)
  try {
    const result = await $fetch<{ preset_preview: NativePresetAttachPreview | null }>(
      url + '/editor-document/preview', {
        method: 'POST',
        body: blazeEditorDocumentPayload(saved.revision, null,
          stageBlazePresetBinding(changes, change), null),
      })
    return result.preset_preview
  } catch (reason) {
    return reportPresetAttachmentFailure(state, reason)
  } finally { setPreviewing(false) }
}

function blazeRouteCommands(state: BlazeDomain) {
  const { setParams, canEdit, protectedJsonDirty, previewing, editorDirty, applying } = state
  function changeTab(next: string) {
    setParams(previous => blazeSectionQuery(previous, next))
  }

  function openPreset(intent: BlazePresetIntent) {
    if (!canEdit || protectedJsonDirty || previewing || editorDirty || applying) return
    setParams(previous => blazePresetQuery(previous, intent))
  }

  function startNativeTemplate(template: NativeTemplateType) {
    if (!canEdit || protectedJsonDirty || previewing || editorDirty || applying) return
    setParams(previous => {
      const query = blazeSectionQuery(previous, 'advanced')
      query.set('template', template)
      return query
    })
  }
  return { changeTab, openPreset, startNativeTemplate }
}

type BlazeRoutes = ReturnType<typeof blazeRouteCommands>

function fieldErrorFor(state: BlazeDomain, changeTab: BlazeRoutes['changeTab']) {
  const { tab, setIssue } = state
  function showFieldError(reason: unknown) {
    const error = reason as { data?: { detail?: { pointer?: unknown } }; response?: { _data?: { detail?: { pointer?: unknown } } } }
    const pointer = error.data?.detail?.pointer ?? error.response?._data?.detail?.pointer
    if (typeof pointer === 'string' && pointer.startsWith('/')) {
      setIssue({ pointer })
      if (tab !== 'advanced') changeTab('advanced')
    }
  }
  return showFieldError
}

function useProtectedBlazeCommands(state: BlazeDomain) {
  const { setIssue, setShowDiff, setChecked, setProtectedDraft, setProtectedOriginal, setProtectedBase } = state
  const acceptProtectedSnapshot = useCallback((revision: number, text: string, document: string) => {
    const snapshot = { revision, text, document }
    setProtectedOriginal(previous => previous?.revision === revision ? previous : snapshot)
    setProtectedBase(snapshot)
    setProtectedDraft(document)
  }, [])
  function editProtectedDraft(text: string) {
    setIssue(null)
    setShowDiff(false)
    setChecked(null)
    setProtectedDraft(text)
  }
  return { acceptProtectedSnapshot, editProtectedDraft }
}

function discardBlazeDocument(state: BlazeDomain) {
  const { saved, savingDocument, previewing, editorDirty, setNameDraft, nameTouched, setChanges, setChecked, setProtectedBase,
    protectedOriginal, setProtectedDraft, setVisualPreview } = state
  if (!saved || savingDocument || previewing || editorDirty) return
  setNameDraft(saved.name)
  nameTouched.current = false
  setChanges(EMPTY_BLAZE_DOCUMENT_CHANGES)
  setChecked(null)
  setProtectedBase(protectedOriginal)
  setProtectedDraft(protectedOriginal?.document ?? emptyProjection)
  setVisualPreview(null)
}

async function checkBlazeDocument(state: BlazeDomain, showFieldError: (reason: unknown) => void) {
  const { saved, canEdit, protectedEntries, protectedBase, previewing, savingDocument, editorDirty,
    setPreviewing, url, changes, setChecked, tr } = state
  if (!saved || !canEdit || state.revisionConflict || !protectedEntries || protectedBase?.revision !== saved.revision ||
    previewing || savingDocument || editorDirty) return
  setPreviewing(true)
  try {
    const preview = await $fetch<DocumentPreview>(url + '/editor-document/preview', {
      method: 'POST', body: blazeEditorDocumentPayload(saved.revision, null, changes, protectedEntries),
    })
    setChecked({ entries: protectedEntries, preview })
    return true
  } catch (reason) {
    showFieldError(reason)
    if (isBlazeRevisionMismatch(reason)) state.setRevisionConflict(true)
    toast.error((reason as { status?: number }).status === 409 ? tr('nativeConflict') : tr('checkRejected'))
  } finally { setPreviewing(false) }
}

function selectBlazeSection(state: BlazeDomain, changeTab: BlazeRoutes['changeTab'], checkProtectedDocument: () => Promise<boolean | undefined>) {
  const { editorDirty, savingDocument, previewing, applying, tab, protectedJsonDirty, verified, protectedEntries, tr } = state
  function selectTab(next: string) {
    if (editorDirty || savingDocument || previewing || applying || next === tab) return
    if (next !== 'advanced' && protectedJsonDirty && !verified) {
      if (!protectedEntries) { toast.error(tr('nativeInvalidJsonToast')); return }
      void checkProtectedDocument().then(ok => { if (ok) changeTab(next) })
      return
    }
    changeTab(next)
  }
  return selectTab
}

function replaceBlazeDraft(state: BlazeDomain, updated: Saved) {
  const { nameTouched, setChanges, setChecked, setProtectedOriginal, setProtectedBase, setProtectedDraft,
    setVisualPreview, setSaved, setNameDraft, setRevisionConflict, setIssue, setShowDiff } = state
  nameTouched.current = false
  setChanges(EMPTY_BLAZE_DOCUMENT_CHANGES)
  setChecked(null)
  setProtectedOriginal(null)
  setProtectedBase(null)
  setProtectedDraft(emptyProjection)
  setVisualPreview(null)
  setSaved(updated)
  setNameDraft(updated.name)
  setRevisionConflict(false)
  setIssue(null)
  setShowDiff(false)
}

async function replaceConflictedBlazeDraft(state: BlazeDomain): Promise<boolean> {
  const { saved, revisionConflict, canEdit, loading, savingDocument, applying, url, tr, setLoading } = state
  if (!saved || !revisionConflict || !canEdit || loading || savingDocument || applying) return false
  setLoading(true)
  try {
    const current = await $fetch<Saved>(url, { retry: 0, query: { compatibility: true } })
    if (!canReplaceBlazeDraft(saved, current)) throw Error('Expected a newer revision of the same editor document')
    replaceBlazeDraft(state, current)
    return true
  } catch {
    toast.error(tr('reloadConflictFailed'))
    return false
  } finally { setLoading(false) }
}

function validBlazeSaveFields(state: BlazeDomain, saved: Saved) {
  const { nameDraft, protectedJsonDirty, protectedBase, protectedEntries, tr } = state
  if (!nameDraft.trim()) { toast.error(tr('pageNameRequired')); return false }
  if (protectedJsonDirty && (protectedBase?.revision !== saved.revision || !protectedEntries)) {
    toast.error(tr('nativeInvalidJsonToast'))
    return false
  }
  return true
}

function saveBlazeRequest(state: BlazeDomain, saved: Saved) {
  const { creating, url, nameDirty, nameDraft, changes, protectedJsonDirty, protectedEntries } = state
  return $fetch<Saved>(url + '/editor-document', {
    method: creating ? 'POST' : 'PUT', retry: 0,
    body: blazeEditorDocumentPayload(saved.revision, nameDirty ? nameDraft.trim() : null, changes, protectedJsonDirty ? protectedEntries : null),
  })
}

async function saveBlazeDocument(state: BlazeDomain, showFieldError: (reason: unknown) => void) {
  const { saved, dirty, canEdit, editorDirty, savingDocument, previewing, applying, setSavingDocument, tr } = state
  if (!saved || !dirty || !canEdit || state.revisionConflict || editorDirty || savingDocument || previewing || applying) return
  if (!validBlazeSaveFields(state, saved)) return
  setSavingDocument(true)
  try {
    const preview = state.protectedJsonDirty ? state.verified : state.visualPreview ?? saved
    replaceBlazeDraft(state, { ...saved, xray_compatible: preview?.xray_compatible, ...await saveBlazeRequest(state, saved) })
    toast.success(tr('documentSaved'))
  } catch (reason) {
    showFieldError(reason)
    const stale = isBlazeRevisionMismatch(reason)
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
    state.setShowDiff(true)
    select('advanced')
  }
}

function useBlazeSessionCommands(state: BlazeDomain, preview: PreviewChanges) {
  const routes = blazeRouteCommands(state)
  const protectedCommands = useProtectedBlazeCommands(state)
  const showFieldError = fieldErrorFor(state, routes.changeTab)
  const checkProtectedDocument = () => checkBlazeDocument(state, showFieldError)
  const selectTab = selectBlazeSection(state, routes.changeTab, checkProtectedDocument)
  return { ...routes, ...protectedCommands, checkProtectedDocument, selectTab,
    saveDocument: () => saveBlazeDocument(state, showFieldError), discardDocument: () => discardBlazeDocument(state),
    restoreVersion: openBlazeHistoryVersion(state, preview, selectTab),
    replaceConflictedDraft: () => replaceConflictedBlazeDraft(state) }
}

function useBlazeCommandPalette(state: BlazeDomain, commands: ReturnType<typeof useBlazeSessionCommands>) {
  const { editorDirty, savingDocument, previewing, loading, loadError, applying, dirty, canReadNodes, revisionConflict } = state
  const { selectTab, discardDocument } = commands
  useLayoutEffect(() => {
    const blocked = editorDirty || savingDocument || previewing || loading || loadError !== null || applying || revisionConflict
    useBlazeCommands.setState({ current: {
      select: selectTab, discard: discardDocument, blocked, canDiscard: dirty && !blocked, canReadNodes,
    } })
    return () => { useBlazeCommands.setState({ current: null }) }
  })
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
  const { changes, saved, canEdit, previewing, protectedJsonDirty, url, tr, revisionConflict } = state
  const stageRule = useCallback((change: BlazeRuleChange) =>
    previewDocumentChanges(stageBlazeRule(changes, change)), [previewDocumentChanges, changes])
  const stageDns = useCallback((change: BlazeDnsChange) =>
    previewDocumentChanges(stageBlazeDns(changes, change)), [previewDocumentChanges, changes])
  const stageAntiDpi = useCallback((change: BlazeAntiDpiChange) =>
    previewDocumentChanges(stageBlazeAntiDpi(changes, change), 'antiDpiFailed'), [previewDocumentChanges, changes])
  const stagePresetBinding = useCallback((change: BlazePresetBindingChange) =>
    previewDocumentChanges(stageBlazePresetBinding(changes, change), 'presetPreviewRejected'), [previewDocumentChanges, changes])
  const previewPresetBinding = useCallback((change: PresetAttachment) => fetchPresetAttachment(state, change),
    [saved, canEdit, previewing, protectedJsonDirty, url, changes, tr, revisionConflict])
  return { stageRule, stageDns, stageAntiDpi, stagePresetBinding, previewPresetBinding }
}

export function useBlazeEditorState(coreId: string, renderAssignments: BlazeCoreEditorAdapterProps['renderAssignments']) {
  const address = useBlazeAddress(coreId)
  const data = { ...useSavedBlazeState(), ...useProtectedBlazeState() }
  const state = { ...address, ...data, ...documentStatus(data) }
  const section = useSectionMemory(address.tab)
  const load = useBlazeDocumentLoader(state)
  const history = useBlazeHistory(state)
  const preview = useNativeBlazePreview(state)
  const commands = useBlazeSessionCommands(state, preview)
  const network = useBlazeNetworkStages(state.changes, preview)
  const entries = useBlazeEntryStages(state, preview)
  const policy = useBlazePolicyStages(state, preview)
  useBlazeCommandPalette(state, commands)
  return { ...state, ...section, ...commands, ...network, ...entries, ...policy, renderAssignments, history, load }
}
