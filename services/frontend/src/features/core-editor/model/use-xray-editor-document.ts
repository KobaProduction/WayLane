import { getCoreConfig, getGetCoreConfigQueryKey, useCreateCoreConfig, useGetCoreConfig, useModifyCoreConfig } from '@/shared/api/generated'
import { queryClient } from '@/shared/lib/query-client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { getCoreEditorAdapter, type CoreEditorModelIssue } from '../lib/core-editor-adapters'
import { selectCoreEditorHasActualChanges } from '../lib/core-editor-change-state'
import { classifyCoreRefetch, coreServerFingerprint, loadedNumericCoreRevision } from '../lib/core-editor-session'
import { isSupportedCoreEditorKind } from '../lib/core-kind'
import { useXrayPersistValidation } from './use-xray-persist-validation-items'
import { useEditorUndo } from './use-editor-undo'
import { selectRawEditPending, useCoreEditorStore } from './core-editor-store'
import { importXrayHistoryDraft, loadedXrayRevision } from './xray-editor-history'
import { coreConfigurationDocumentUrl, coreConfigurationListUrl, numericCoreWriteFence } from '@/entities/core-config'

const xrayModelAdapter = getCoreEditorAdapter('xray')

type EditorTranslation = ReturnType<typeof useTranslation>['t']
type PersistValidation = ReturnType<typeof useXrayPersistValidation>
type EditorStore = ReturnType<typeof useCoreEditorStore.getState>

async function readScopedXrayDocument(id: number, signal: AbortSignal) {
  const document = await getCoreConfig(id, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
  if (document?.id !== id) throw new Error('Saved Xray configuration does not match the requested ID')
  return document
}

function useCoreDocumentQuery(coreIdParam?: string) {
  const isNew = coreIdParam === 'new'
  const numericId = coreIdParam && !isNew ? Number(coreIdParam) : NaN
  const validId = Number.isSafeInteger(numericId) && numericId > 0
  const { data, isLoading, isError, isFetching, refetch } = useGetCoreConfig(validId ? numericId : 0, {
    query: {
      enabled: validId,
      retry: false,
      networkMode: 'always',
      queryFn: ({ signal }) => readScopedXrayDocument(numericId, signal),
    },
  })
  const coreData = data?.id === numericId ? data : undefined
  return { isNew, numericId, validId, coreData, isLoading, isError: isError || (!!data && !coreData), isFetching, refetch }
}

type CoreQuery = ReturnType<typeof useCoreDocumentQuery>

function useDocumentStoreState() {
  const hydrated = useCoreEditorStore(s => s.hydrated)
  const coreName = useCoreEditorStore(s => s.coreName)
  const hasActualChanges = useCoreEditorStore(selectCoreEditorHasActualChanges)
  const serverBaseline = useCoreEditorStore(s => s.serverHydratedFingerprint)
  const rawPending = useCoreEditorStore(selectRawEditPending)
  const xrayProfile = useCoreEditorStore(s => s.xrayProfile)
  const xrayImportWarnings = useCoreEditorStore(s => s.xrayImportWarnings)
  return { hydrated, coreName, hasActualChanges, serverBaseline, rawPending, xrayProfile, xrayImportWarnings }
}

function useDocumentStoreActions() {
  const initFromCore = useCoreEditorStore(s => s.initFromCore)
  const initNew = useCoreEditorStore(s => s.initNew)
  const reset = useCoreEditorStore(s => s.reset)
  const setCoreName = useCoreEditorStore(s => s.setCoreName)
  const discardDraft = useCoreEditorStore(s => s.discardDraft)
  return { initFromCore, initNew, reset, setCoreName, discardDraft }
}

type DocumentState = ReturnType<typeof useDocumentStoreState>
type DocumentActions = ReturnType<typeof useDocumentStoreActions>

function useDocumentLifecycle({ reset, initNew }: DocumentActions, isNew: boolean) {
  useEffect(() => () => reset(), [reset])
  // Search-only navigation must not recreate a document and discard edited fields.
  useEffect(() => {
    const state = useCoreEditorStore.getState()
    if (isNew && (!state.hydrated || !state.isNew)) initNew()
  }, [isNew, initNew])
}

function hydrateIfServerDocumentChanged(
  coreData: NonNullable<CoreQuery['coreData']>,
  fingerprint: string | null,
  initFromCore: DocumentActions['initFromCore'],
): void {
  const state = useCoreEditorStore.getState()
  if (state.coreId !== coreData.id || !state.hydrated) {
    initFromCore(coreData)
    return
  }
  if (!selectCoreEditorHasActualChanges(state) && state.serverHydratedFingerprint !== fingerprint) {
    initFromCore(coreData, { preserveNavigation: true })
  }
}

function useDocumentReadStatus(query: CoreQuery, state: DocumentState) {
  const { isNew, validId, coreData, isError } = query
  const { hydrated, serverBaseline, hasActualChanges } = state
  const serverFingerprint = useMemo(() => validId && coreData ? coreServerFingerprint(coreData) : null, [validId, coreData])
  const unsupportedType = !!coreData && !isSupportedCoreEditorKind(coreData.type)
  const refetchDecision = serverFingerprint === null ? 'unchanged' : classifyCoreRefetch(serverBaseline, serverFingerprint, hasActualChanges)
  const remoteConflict = !isNew && hydrated && refetchDecision === 'conflict'
  const readFailed = !isNew && isError
  const revision = useMemo(() => loadedNumericCoreRevision(coreData, serverBaseline), [coreData, serverBaseline])
  const revisionUnavailable = !isNew && hydrated && revision === null && !remoteConflict
  return { serverFingerprint, unsupportedType, remoteConflict, readFailed, revision, revisionUnavailable }
}

type ReadStatus = ReturnType<typeof useDocumentReadStatus>

function useDocumentServerHydration(
  query: CoreQuery, status: ReadStatus, initFromCore: DocumentActions['initFromCore'],
  hasActualChanges: boolean, saving: boolean, savingRef: { current: boolean },
): void {
  const { isNew, validId, coreData, isError } = query
  const { unsupportedType, serverFingerprint } = status
  useEffect(() => {
    if (isNew || !validId || !coreData || unsupportedType || isError || savingRef.current) return
    hydrateIfServerDocumentChanged(coreData, serverFingerprint, initFromCore)
  }, [isNew, validId, coreData, serverFingerprint, initFromCore, unsupportedType, isError, hasActualChanges, saving])
}

function usePreSaveIssues(state: DocumentState, items: PersistValidation['items']): CoreEditorModelIssue[] {
  const { hydrated, xrayProfile } = state
  return hydrated && xrayProfile ? items : []
}

function useDocumentEditHistory(state: DocumentState, saving: boolean) {
  const { coreName, xrayProfile, rawPending, hydrated } = state
  const excludeInboundTags = useCoreEditorStore(s => s.excludeInboundTags)
  const fallbacksInboundTags = useCoreEditorStore(s => s.fallbacksInboundTags)
  const baseline = useCoreEditorStore(s => s.persistedSnapshot)
  const undoDraft = useMemo(() => ({ coreName, xrayProfile, excludeInboundTags, fallbacksInboundTags }),
    [coreName, xrayProfile, excludeInboundTags, fallbacksInboundTags])
  return useEditorUndo(undoDraft, baseline, snapshot => {
    useCoreEditorStore.setState({ ...snapshot, dirty: true })
    useCoreEditorStore.getState().syncMonacoFromDraft()
  }, saving || rawPending || !hydrated)
}

async function currentServerMatches(query: CoreQuery, state: EditorStore, t: EditorTranslation): Promise<boolean> {
  if (!query.validId) return false
  // Re-read for an actionable conflict message, then let Xray's revision CAS close the race.
  const { data } = await query.refetch({ throwOnError: true })
  if (data && isSupportedCoreEditorKind(data.type) &&
      coreServerFingerprint(data) === state.serverHydratedFingerprint) return true
  toast.error(t('coreEditor.session.serverChanged'))
  return false
}

function invalidDocumentMessage(issues: readonly CoreEditorModelIssue[], t: EditorTranslation): void {
  const first = issues[0]?.issue
  toast.error(first ? `${first.path}: ${first.message}` : t('coreEditor.validationErrors'))
}

function validateSaveDocument(state: EditorStore, validation: PersistValidation, t: EditorTranslation): Record<string, unknown> | null {
  if (!state.xrayProfile) return null
  const result = xrayModelAdapter.validateDocument(state.xrayProfile, { presetBindings: validation.bindings })
  if (result.status === 'valid') return result.document
  invalidDocumentMessage(result.status === 'invalid' ? result.issues : [], t)
  return null
}

function savedDocumentPayload(state: EditorStore, name: string, config: Record<string, unknown>) {
  return {
    name, type: 'xray' as const, config,
    exclude_inbound_tags: state.excludeInboundTags,
    fallbacks_inbound_tags: state.fallbacksInboundTags,
  }
}

function saveFailureMessage(error: unknown): string {
  const err = error as { data?: { detail?: unknown }; response?: { _data?: { detail?: unknown }; data?: { detail?: unknown } }; message?: string }
  const detail = err?.data?.detail ?? err?.response?._data?.detail ?? err?.response?.data?.detail
  if (typeof detail === 'string') return detail
  return detail ? JSON.stringify(detail) : (err?.message ?? String(error))
}

function isRevisionConflict(error: unknown): boolean {
  const err = error as { status?: number; statusCode?: number; response?: { status?: number } } | undefined
  return (err?.status ?? err?.statusCode ?? err?.response?.status) === 409
}

function showDocumentSaveError(ctx: SaveContext, error: unknown) {
  if (isRevisionConflict(error) && !ctx.query.isNew) {
    toast.error(ctx.t('coreEditor.session.serverChanged'))
    void ctx.query.refetch()
    return
  }
  toast.error(saveFailureMessage(error))
}

function useSaveProgress() {
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  const handlePresetPendingChange = useCallback((busy: boolean) => {
    savingRef.current = busy
    setSaving(busy)
  }, [])
  const [nameSubmitAttempted, setNameSubmitAttempted] = useState(false)
  const createMutation = useCreateCoreConfig()
  const modifyMutation = useModifyCoreConfig()
  return {
    savingRef, saving, handlePresetPendingChange, nameSubmitAttempted, setNameSubmitAttempted, createMutation, modifyMutation,
    isSaving: () => savingRef.current,
  }
}

type SaveProgress = ReturnType<typeof useSaveProgress>

function useCreatedDocumentNavigation(saving: boolean, hasActualChanges: boolean, navigate: ReturnType<typeof useNavigate>) {
  const [createdId, setCreatedId] = useState<number>()
  useEffect(() => {
    if (createdId && !saving && !hasActualChanges) void navigate(coreConfigurationDocumentUrl(createdId, 'xray'), { replace: true })
  }, [createdId, saving, hasActualChanges, navigate])
  return setCreatedId
}

type SaveContext = {
  query: CoreQuery
  store: DocumentState & DocumentActions
  progress: SaveProgress
  validation: PersistValidation
  saveBlocked: boolean
  revision: number | null
  t: EditorTranslation
  setCreatedId: ReturnType<typeof useCreatedDocumentNavigation>
}

function acceptSavedCore(ctx: SaveContext, name: string, result: NonNullable<CoreQuery['coreData']>): void {
  const { query, store, t, setCreatedId } = ctx
  // Use the actual server response, including managed projections, not the current draft.
  queryClient.setQueryData(getGetCoreConfigQueryKey(result.id), result)
  if (query.isNew) useCoreEditorStore.getState().markClean()
  else store.initFromCore(result, { preserveNavigation: true })
  toast.success(t(query.isNew ? 'coreConfigModal.createSuccess' : 'coreConfigModal.editSuccess', { name }))
  void queryClient.invalidateQueries({ queryKey: ['/api/cores'] })
  void queryClient.invalidateQueries({ queryKey: ['/api/cores/simple'] })
  if (query.isNew) setCreatedId(result.id)
  else void queryClient.invalidateQueries({ queryKey: getGetCoreConfigQueryKey(query.numericId) })
}

async function persistEditedDocument(ctx: SaveContext, state: EditorStore, name: string): Promise<void> {
  if (!ctx.query.isNew && !(await currentServerMatches(ctx.query, state, ctx.t))) return
  const config = validateSaveDocument(state, ctx.validation, ctx.t)
  if (!config) return
  const fence = numericCoreWriteFence(ctx.query.isNew, ctx.revision)
  if (fence === null) return
  const data = { ...savedDocumentPayload(state, name, config), ...fence }
  const { createMutation, modifyMutation } = ctx.progress
  const result = ctx.query.isNew
    ? await createMutation.mutateAsync({ data })
    : await modifyMutation.mutateAsync({ coreId: ctx.query.numericId, data, params: { restart_nodes: false } })
  acceptSavedCore(ctx, name, result)
}

function canUseSaveSnapshot(state: EditorStore): boolean {
  return !state.monacoDirty && !state.rawSectionPending && state.hydrated
}

function beginDocumentNameValidation(ctx: SaveContext, name: string): boolean {
  ctx.progress.setNameSubmitAttempted(!name)
  if (!name) toast.error(ctx.t('coreConfigModal.nameRequired', { defaultValue: 'Core name is required' }))
  return Boolean(name)
}

async function submitDocument(ctx: SaveContext): Promise<void> {
  const { progress, saveBlocked } = ctx
  if (progress.savingRef.current || saveBlocked) return
  const state = useCoreEditorStore.getState()
  if (!canUseSaveSnapshot(state)) return
  if (!ctx.query.isNew && (ctx.revision === null ||
    loadedNumericCoreRevision(ctx.query.coreData, state.serverHydratedFingerprint) !== ctx.revision)) return
  const name = state.coreName.trim()
  if (!beginDocumentNameValidation(ctx, name)) return
  progress.handlePresetPendingChange(true)
  try {
    await persistEditedDocument(ctx, state, name)
  } catch (error) {
    showDocumentSaveError(ctx, error)
  } finally {
    progress.handlePresetPendingChange(false)
  }
}

function discardEditorDraftByUser({ store, progress }: SaveContext): void {
  store.discardDraft()
  progress.setNameSubmitAttempted(false)
}

function updateDocumentName({ store, progress }: SaveContext, value: string): void {
  store.setCoreName(value)
  if (value.trim()) progress.setNameSubmitAttempted(false)
}

function stageXrayVersion(ctx: SaveContext, archivedRevision: number, draft: unknown): void {
  const live = useCoreEditorStore.getState()
  const currentRevision = loadedXrayRevision(ctx.query.coreData, live.serverHydratedFingerprint)
  if (ctx.progress.savingRef.current || live.coreId !== ctx.query.numericId ||
    currentRevision === null || currentRevision !== ctx.revision || archivedRevision > currentRevision ||
    !Number.isSafeInteger(archivedRevision) || archivedRevision < 1 || selectCoreEditorHasActualChanges(live)) {
    throw new Error(ctx.t('coreEditor.session.serverChanged'))
  }
  const archived = importXrayHistoryDraft(draft)
  if (!archived) throw new Error(ctx.t('coreEditor.validationErrors'))
  useCoreEditorStore.setState(archived)
  // Never hydrate or mark clean: undo, diff and CAS retain the loaded live baseline.
  useCoreEditorStore.getState().syncMonacoFromDraft()
}

function useDocumentEditorCommands(ctx: SaveContext, navigate: ReturnType<typeof useNavigate>) {
  const { progress, store, query, t } = ctx
  const handleBack = useCallback(() => navigate(coreConfigurationListUrl()), [navigate])
  return {
    handleBack,
    handleDiscard: () => discardEditorDraftByUser(ctx),
    handleNameChange: (value: string) => updateDocumentName(ctx, value),
    handlePresetPendingChange: progress.handlePresetPendingChange,
    handleSave: () => submitDocument(ctx),
    openVersion: async (archivedRevision: number, draft: unknown) => { stageXrayVersion(ctx, archivedRevision, draft) },
    canSaveCore: store.hydrated && (query.isNew || store.hasActualChanges) && !ctx.saveBlocked,
    showNameRequired: progress.nameSubmitAttempted && store.coreName.trim() === '',
    nameRequiredMessage: t('coreConfigModal.nameRequired', { defaultValue: 'Core name is required' }),
    saving: progress.saving || progress.createMutation.isPending || progress.modifyMutation.isPending,
    isSaving: progress.isSaving,
  }
}

function isDocumentSaveBlocked(
  query: CoreQuery, state: DocumentState, status: ReadStatus,
  readiness: PersistValidation['readiness'], issueCount: number,
): boolean {
  return state.rawPending || status.readFailed || status.remoteConflict || status.unsupportedType || status.revisionUnavailable ||
    (!query.isNew && query.isFetching) || readiness !== 'ready' || issueCount > 0
}

export function useXrayEditorDocument(coreIdParam?: string) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const query = useCoreDocumentQuery(coreIdParam)
  const store = { ...useDocumentStoreActions(), ...useDocumentStoreState() }
  const progress = useSaveProgress()
  useDocumentLifecycle(store, query.isNew)
  const status = useDocumentReadStatus(query, store)
  useDocumentServerHydration(query, status, store.initFromCore, store.hasActualChanges, progress.saving, progress.savingRef)
  const validation = useXrayPersistValidation()
  const preSaveIssues = usePreSaveIssues(store, validation.items)
  const saveBlocked = isDocumentSaveBlocked(query, store, status, validation.readiness, preSaveIssues.length)
  const setCreatedId = useCreatedDocumentNavigation(progress.saving, store.hasActualChanges, navigate)
  const history = useDocumentEditHistory(store, progress.saving)
  const commands = useDocumentEditorCommands({ query, store, progress, validation, saveBlocked, revision: status.revision, t, setCreatedId }, navigate)
  return {
    ...query, ...store, ...status, ...commands, ...history, preSaveIssues, saveBlocked,
    validationReadiness: validation.readiness, refetchBindings: validation.refetchBindings,
  }
}
