import { useMemo } from 'react'
import { xrayPreviewDocument } from '../../lib/xray-adapter'
import { ConfigurationPreview, ResolvedPreview } from '../shared/configuration-preview'
import { useTranslation } from 'react-i18next'
import { getCoreEditorAdapter } from '../../lib/core-editor-adapters'
import { hasPermission, isOwner, useAdmin } from '@/entities/administrator'
import { Alert, AlertDescription, AlertTitle } from '@/shared/ui/alert'
import { Button } from '@/shared/ui/button'
import { useXrayEditorDocument } from '../../model/use-xray-editor-document'
import { useEditorTabUrl } from '../../model/use-editor-tab-url'
import { useCoreEditorStore } from '../../model/core-editor-store'
import type { CoreEditorWorkspaceProps, DocumentSourceProps } from '../shell/core-editor-workspace'
import { CoreEditorLoadingSkeleton } from './core-editor-loading-skeleton'
import { XrayAssignments } from './xray-assignments'
import { NumericSection } from './numeric-sections'

type EditorDocument = ReturnType<typeof useXrayEditorDocument>

function stageJson(document: Record<string, unknown>) {
  const result = getCoreEditorAdapter('xray').parseDocument(document)
  if (!result.ok || result.errors.length) return false
  useCoreEditorStore.setState({ xrayProfile: result.model, xrayImportWarnings: result.warnings, dirty: true })
  return true
}

function XrayPreview({ source, document, owner }: { source: Record<string, unknown>; document: EditorDocument; owner: boolean }) {
  const { revision, numericId, isNew, bindings } = document
  const body = useMemo(() => ({ config: source, expected_revision: revision }), [revision, source])
  if (!owner) return <ConfigurationPreview document={xrayPreviewDocument(source, bindings)} />
  return <ResolvedPreview plaintext url={`/api/core/${isNew ? 'new' : numericId}/editor-document/preview`} revision={revision} body={body} />
}

function useXrayAdapterState(documentId: string) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const document = useXrayEditorDocument(documentId)
  const { validId } = document
  const canReadAssignments = getCoreEditorAdapter('xray').capabilities.assignments && validId &&
    hasPermission(admin, 'nodes', 'read') && hasPermission(admin, 'cores', 'read')
  const canApplyAssignments = canReadAssignments && hasPermission(admin, 'nodes', 'update_core')
  const canOpenHistory = hasPermission(admin, 'cores', 'read') && hasPermission(admin, 'cores', 'update')
  const activeSection = useEditorTabUrl(canReadAssignments || (validId && canOpenHistory))
  const profile = document.xrayProfile
  const source = useMemo(() => activeSection === 'advanced' && profile
    ? getCoreEditorAdapter('xray').serializeDocument(profile) : undefined, [activeSection, profile])
  const owner = isOwner(admin)
  const json = source ? { source, plaintext: owner, stage: stageJson, preview: <XrayPreview source={source} document={document} owner={owner} /> } : undefined
  return { t, document, canReadAssignments, canApplyAssignments, canOpenHistory, activeSection, json }
}

type XrayAdapterProps = { model: ReturnType<typeof useXrayAdapterState> }

function numericNameField(model: XrayAdapterProps['model']) {
  const { t, document } = model
  const { handleNameChange, nameRequiredMessage, showNameRequired, xrayImportWarnings } = document
  const notes = xrayImportWarnings.length > 0 && <Alert>
    <AlertTitle>{t('coreEditor.importWarnings')}</AlertTitle>
    <AlertDescription><ul className="list-inside list-disc text-sm">
      {xrayImportWarnings.slice(0, 6).map((w, index) => <li key={index}>{w}</li>)}
    </ul></AlertDescription>
  </Alert>
  return { onNameChange: handleNameChange, notes, isError: showNameRequired, placeholder: showNameRequired ? nameRequiredMessage : undefined }
}

type XrayRouteStage = 'loading' | 'error' | 'invalid' | 'unsupported' | 'hydrating' | 'ready'

function xrayEditorRouteStage(document: EditorDocument): XrayRouteStage {
  const { isNew, validId, isLoading, hydrated, isError, coreData, unsupportedType } = document
  if (!isNew && validId && isLoading) return 'loading'
  if (!isNew && validId && !hydrated && (isError || !coreData)) return 'error'
  if (!isNew && !validId) return 'invalid'
  if (unsupportedType) return 'unsupported'
  if (!hydrated) return 'hydrating'
  return 'ready'
}

function EditorLoadingState({ kind }: { kind?: 'xray' }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CoreEditorLoadingSkeleton coreKind={kind} />
    </div>
  )
}

function XrayEditorUnavailable({ model, stage }: XrayAdapterProps & { stage: Exclude<XrayRouteStage, 'ready'> }) {
  const { t, document } = model
  const { isFetching, handleBack, refetch } = document
  if (stage === 'loading') return <EditorLoadingState />
  if (stage === 'hydrating') return <EditorLoadingState kind="xray" />
  if (stage === 'unsupported') return (
    <div className="space-y-4 p-4">
      <Alert variant="destructive"><AlertDescription>{t('coreEditor.session.unsupportedType')}</AlertDescription></Alert>
      <Button variant="outline" onClick={handleBack}>{t('coreEditor.backToList')}</Button>
    </div>
  )
  return (
    <div className="space-y-4 py-8">
      {stage === 'error' ? (
        <>
          <p role="alert" className="text-destructive text-sm">{t('coreEditor.loadFailed', { defaultValue: 'Could not load this core.' })}</p>
          <Button type="button" variant="outline" disabled={isFetching} onClick={() => { void refetch() }}>{t('nodes.infrastructure.refresh')}</Button>
        </>
      ) : <p className="text-muted-foreground text-sm">{t('coreEditor.invalidId', { defaultValue: 'Invalid core id.' })}</p>}
      <Button type="button" variant="outline" onClick={handleBack}>{t('coreEditor.backToList', { defaultValue: 'Back to cores' })}</Button>
    </div>
  )
}

function XrayDocumentStatus({ model }: XrayAdapterProps) {
  const { t, document } = model
  const { readFailed, remoteConflict, unsupportedType, isFetching, refetch, revisionUnavailable } = document
  const failure = unsupportedType ? 'coreEditor.session.unsupportedType' : remoteConflict ? 'coreEditor.session.serverChanged' : 'coreEditor.session.readFailed'
  const missingRevision = revisionUnavailable && !readFailed && !unsupportedType
  return (
    <>
      {(readFailed || remoteConflict || unsupportedType) && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{t(failure)}</span>
            {readFailed && <Button variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch() }}>{t('nodes.infrastructure.refresh')}</Button>}
          </AlertDescription>
        </Alert>
      )}
      {missingRevision && <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span>{t('coreEditor.session.revisionUnavailable', { defaultValue: 'The current Core revision is unavailable. Refresh before saving or applying.' })}</span>
        <Button variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>{t('nodes.infrastructure.refresh')}</Button>
      </AlertDescription></Alert>}
    </>
  )
}

function XrayBindingStatus({ model }: XrayAdapterProps) {
  const { t, document } = model
  if (document.validationReadiness === 'checking') return (
    <p role="status" className="text-muted-foreground text-sm">
      {t('coreEditor.session.checkingBindings', { defaultValue: 'Checking managed preset bindings…' })}
    </p>
  )
  if (document.validationReadiness !== 'unavailable') return null
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex items-center justify-between gap-2">
        <span>{t('coreEditor.session.bindingsUnavailable', { defaultValue: 'Could not verify managed preset bindings. Refresh before saving.' })}</span>
        <Button variant="outline" size="sm" onClick={() => void document.refetchBindings()}>{t('nodes.infrastructure.refresh')}</Button>
      </AlertDescription>
    </Alert>
  )
}

function XrayAssignmentWorkspace({ model }: XrayAdapterProps) {
  const { document, canApplyAssignments } = model
  const { admin } = useAdmin()
  const actorScope = admin ? JSON.stringify([admin.id ?? null, admin.username]) : ''
  return <XrayAssignments key={JSON.stringify([actorScope, document.numericId, canApplyAssignments])} actorScope={actorScope} coreId={document.numericId} revision={document.revision} canApply={canApplyAssignments}
      blocked={document.saveBlocked || document.hasActualChanges || document.saving || document.revision === null} />
}

function XrayWorkspaceMain({ model }: XrayAdapterProps) {
  return (
    <div className="space-y-3">
      <XrayDocumentStatus model={model} />
      <XrayBindingStatus model={model} />
      <NumericSection active={model.activeSection} onPresetPendingChange={model.document.handlePresetPendingChange} />
    </div>
  )
}

function xrayWorkspaceIdentity(d: EditorDocument) {
  return {
    engine: 'xray' as const,
    documentId: d.isNew || !d.validId ? null : d.numericId,
    revision: d.revision,
    name: d.coreName,
    dirty: d.hasActualChanges,
    navigationDirty: d.hasActualChanges,
    blockInDocumentNavigation: false,
    canSave: d.canSaveCore,
  }
}

function xrayWorkspaceSession(d: EditorDocument, canOpenHistory: boolean): CoreEditorWorkspaceProps['session'] {
  return {
    ...xrayWorkspaceIdentity(d),
    undo: d.undo,
    redo: d.redo,
    openVersion: canOpenHistory && d.revision !== null ? d.openVersion : undefined,
    onSave: d.handleSave,
    onDiscard: d.handleDiscard,
    onCancel: d.handleBack,
    saving: d.saving,
    isSaving: d.isSaving,
  }
}

export default function NumericDocument({ documentId, children }: DocumentSourceProps) {
  const model = useXrayAdapterState(documentId)
  const { document, canReadAssignments, canOpenHistory, activeSection } = model
  const stage = xrayEditorRouteStage(document)
  if (stage !== 'ready') return <XrayEditorUnavailable model={model} stage={stage} />
  return children({
    session: xrayWorkspaceSession(document, canOpenHistory),
    json: model.json,
    nameField: numericNameField(model),
    navigation: {
      active: activeSection,
      select: id => useCoreEditorStore.getState().setActiveSection(id),
      blocked: document.saving,
    },
    validation: document.preSaveIssues,
    main: <XrayWorkspaceMain model={model} />,
    assignments: canReadAssignments ? <XrayAssignmentWorkspace model={model} /> : null,
  })
}
