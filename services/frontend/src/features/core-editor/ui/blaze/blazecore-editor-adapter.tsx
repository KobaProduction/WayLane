import { useState, type ComponentProps } from 'react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { coreConfigurationListUrl, NATIVE_TEMPLATE_TYPES } from '@/entities/core-config'
import { emptyProjection } from '../../lib/blaze-protected-file'
import { useBlazeEditorState, type BlazeCoreEditorAdapterProps } from '../../model/blaze/use-blaze-editor-state'
import { ConfigDiffPanel } from '../shared/config-diff-panel'
import type { CoreEditorWorkspaceProps, DocumentSourceProps } from '../shell/core-editor-workspace'
import { BlazeCorePresetsSection } from './blazecore-presets-section'
import { BlazeCoreOutboundsSection } from './blazecore-outbounds-section'
import { BlazeRuntimeControls } from './runtime-controls'
import { BlazeCoreDnsSection } from './blazecore-dns-section'
import { BlazeCoreNativeTemplatesSection } from './blazecore-native-templates-section'
import { BlazeCoreInboundsSection } from './blazecore-inbounds-section'
import { BlazeCoreRoutingSection } from './blazecore-routing-section'


type BlazeEditorState = ReturnType<typeof useBlazeEditorState>

function sharedNameField(state: BlazeEditorState): CoreEditorWorkspaceProps['nameField'] {
  const { tr, canEdit, savingDocument, saved, creating, nameTouched, setNameDraft } = state
  return {
    maxLength: 128,
    disabled: savingDocument || !saved || (!canEdit && !state.revisionConflict),
    readOnly: state.revisionConflict,
    placeholder: creating ? undefined : saved?.name || tr('pageFallbackName'),
    onNameChange(value) {
      nameTouched.current = value !== saved?.name
      setNameDraft(value)
    },
  }
}

function BlazeRevisionWarning({ state }: { state: BlazeEditorState }) {
  const { t, tr, loading, revisionConflict, replaceConflictedDraft } = state
  const [dialog, setDialog] = useState(false)
  if (!revisionConflict) return null
  return <div role="alert" data-testid="blaze-revision-conflict" className="space-y-2 rounded border border-destructive/40 p-3">
    <p>{t('coreEditor.session.serverChanged')}</p>
    <AlertDialog open={dialog} onOpenChange={open => { if (!loading) setDialog(open) }}>
      <AlertDialogTrigger asChild><Button type="button" variant="outline" size="sm">{tr('reloadConflict')}</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr('reloadConflict')}</AlertDialogTitle>
          <AlertDialogDescription>{tr('reloadConflictConfirm')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading}>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={loading} onClick={event => {
            event.preventDefault()
            void replaceConflictedDraft().then(loaded => { if (loaded) setDialog(false) })
          }}>{tr('reloadConflict')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

function BlazeDraftFeedback({ state }: { state: BlazeEditorState }) {
  const { tr, loadError, load, loading, saved, tab, stagedDirty, protectedJsonDirty, protectedOriginal, protectedBase, protectedText,
    showDiff, setShowDiff, canEdit, checkProtectedDocument, protectedEntries, verified, previewing, savingDocument, editorDirty } = state
  return <>
    {loadError && <div role="alert" data-testid={loadError === 'unsupported-document' ? 'blaze-unsupported-document' : undefined}
      className="space-y-3 rounded-md border border-destructive/40 p-4 text-sm">
      <p>{tr(loadError === 'unsupported-document' ? 'pageUnsupportedDocument' : 'pageLoadError')}</p>
      <Button type="button" variant="outline" size="sm" onClick={() => void load()}>{tr('pageRetry')}</Button>
    </div>}
    {loading && !saved && <p role="status" className="text-sm text-muted-foreground">{tr('pageLoading')}</p>}
    {stagedDirty && !protectedJsonDirty && protectedOriginal && protectedBase && tab === 'advanced' &&
      <details open={showDiff} className="space-y-2" onToggle={event => setShowDiff(event.currentTarget.open)}>
        <summary className="cursor-pointer text-sm font-medium">{tr('compareDraft')}</summary>
        {showDiff && <ConfigDiffPanel before={JSON.parse(protectedOriginal.document)} after={JSON.parse(protectedText)} />}
      </details>}
    {saved && !loadError && canEdit && protectedJsonDirty && <div className="flex flex-wrap items-center gap-3 text-sm">
      <Button type="button" size="sm" variant="outline" onClick={() => void checkProtectedDocument()}
        disabled={!!verified || !protectedEntries || previewing || savingDocument || editorDirty}>
        {tr('checkDraft')}
      </Button>
      <span role="status">{tr(verified ? 'checkPassed' : 'checkNeeded')}</span>
      {verified && tab === 'advanced' && <Button type="button" size="sm" variant="outline"
        aria-expanded={showDiff} onClick={() => setShowDiff(value => !value)}>{tr('compareDraft')}</Button>}
      {verified && tab === 'advanced' && showDiff && <div className="w-full min-w-0">
        <ConfigDiffPanel before={verified.base_document} after={verified.document} />
      </div>}
    </div>}
  </>
}

function BlazeInboundEditor({ state }: { state: BlazeEditorState }) {
  const { saved, tab, canEdit, dirty, previewing, protectedJsonDirty, verified, visualPreview, protectedBase,
    acceptProtectedSnapshot, editProtectedDraft, stageInbound, stageEntryChange, stageEntryRemove, stageBulkRemove, setEditorDirty,
    openPreset } = state
  if (!saved || tab !== 'inbounds') return null
  return <BlazeCoreInboundsSection key={saved.id} configId={saved.id}
      sourceRevision={saved.revision} nativeSummary={verified?.native_summary ?? visualPreview?.native_summary ?? saved.native_summary} canEdit={canEdit}
      disableImmediateWrites={dirty || previewing} disableStaging={protectedJsonDirty || previewing}
      draftSnapshot={verified?.inbounds ?? visualPreview?.inbounds ?? null} protectedDocument={verified?.document ?? null}
      protectedSnapshot={protectedBase} protectedDraft={verified ? JSON.stringify(verified.document) : protectedBase?.document ?? emptyProjection}
      onProtectedSnapshot={acceptProtectedSnapshot} onProtectedDraftChange={editProtectedDraft}
      onStageInbound={stageInbound} onStageEndpoint={stageEntryChange} onStageEntryRemove={stageEntryRemove} onBulkRemove={stageBulkRemove}
      onDirtyChange={setEditorDirty}
      onBindPreset={(target, field) => openPreset({ kind: 'inbound-secret', target, field })}
      onBindTlsPreset={target => openPreset({ kind: 'listener-tls', target })}
      onBindWgPeerPreset={(target, peer, slot) => openPreset({ kind: 'listener-peer', target, peer, slot })} />
}

function BlazePrimarySections({ state }: { state: BlazeEditorState }) {
  const { saved, tab, canEdit, dirty, previewing, protectedJsonDirty, verified, visualPreview,
    stageEntryChange, stageEntryRemove, stageBulkRemove, setEditorDirty, openPreset, startNativeTemplate, selectTab,
    changes, stageGroup, stageEgress, stageAntiDpi, stageDns, savingDocument, stageRoute, stageRule } = state
  return <>
    <BlazeInboundEditor state={state} />
    {saved && tab === 'outbounds' && <BlazeCoreOutboundsSection
      configId={saved.id} sourceRevision={saved.revision} canEdit={canEdit}
      onCreateTemplate={startNativeTemplate} onNavigateRouting={() => selectTab('routing')}
      onNavigatePresets={(target, path, hop, slot) => openPreset({ kind: 'egress-hop', target, path, hop, slot })}
      disableImmediateWrites={dirty || previewing} disableStaging={protectedJsonDirty || previewing}
      draftGraph={verified?.routing_graph ?? visualPreview?.routing_graph ?? null} draftAntiDpi={verified?.anti_dpi ?? visualPreview?.anti_dpi ?? null} stagedGroupPolicies={changes.groups}
      onStageGroupPolicy={stageGroup} onStageEndpoint={stageEntryChange} onStageEntryRemove={stageEntryRemove} onBulkRemove={stageBulkRemove}
      onStageEgress={stageEgress} onStageAntiDpi={stageAntiDpi} onDirtyChange={setEditorDirty} />}
    {saved && tab === 'dns' && <BlazeCoreDnsSection
      configId={saved.id} revision={saved.revision} canEdit={canEdit && !protectedJsonDirty}
      draftSnapshot={verified?.dns ?? visualPreview?.dns ?? null} onStageDns={stageDns} onDirtyChange={setEditorDirty} />}
    {saved && tab === 'routing' && <BlazeCoreRoutingSection key={saved.id}
      configId={saved.id} revision={saved.revision} canEdit={canEdit && !protectedJsonDirty} saving={savingDocument}
      draftGraph={verified?.routing_graph ?? visualPreview?.routing_graph ?? null} draftRules={verified?.routing_rules ?? visualPreview?.routing_rules ?? null} onNavigateOutbounds={() => selectTab('outbounds')}
      stagedRoutes={changes.routing} onStagePolicy={stageEntryChange} onStageRoute={stageRoute} onStageRule={stageRule}
      onDirtyChange={setEditorDirty} />}
  </>
}

function boundedQueryIndex(params: URLSearchParams, key: string, limit: number): number | undefined {
  const value = params.get(key) ?? ''
  if (!/^(0|[1-9]\d*)$/.test(value)) return undefined
  const index = Number(value)
  return index < limit ? index : undefined
}

function readPresetIntent(params: URLSearchParams): ComponentProps<typeof BlazeCorePresetsSection>['initialIntent'] {
  const name = params.get('presetTarget')
  const kind = params.get('presetKind')
  const field = params.get('presetSlot')
  if (!name || !field) return null
  if (kind === 'listener') {
    if (field === 'tls.certificate_pair') return { name, kind, field }
    const peerIndex = boundedQueryIndex(params, 'presetPeer', 32)
    return peerIndex !== undefined && (field === 'wg.peer_public_key' || field === 'wg.pre_shared_key')
      ? { name, kind, field, peerIndex } : null
  }
  if (kind !== 'egress') return null
  const pathName = params.get('presetPath')
  const hopIndex = boundedQueryIndex(params, 'presetHop', 3)
  return pathName && hopIndex !== undefined ? { name, kind, field, pathName, hopIndex } : null
}

function BlazePresetSections({ state }: { state: BlazeEditorState }) {
  const { saved, tab, params, canEdit, canCreateBlock, dirty, protectedJsonDirty, verified, visualPreview, stagePresetBinding,
    previewPresetBinding, setEditorDirty, issue, protectedBase, protectedDraft, acceptProtectedSnapshot, editProtectedDraft,
    previewing, stageEntryChange, url, savingDocument } = state
  return <>
    {saved && tab === 'presets' && <BlazeCorePresetsSection
      configId={saved.id} revision={saved.revision} canEdit={canEdit && !protectedJsonDirty} canCreateBlock={canCreateBlock} documentDirty={dirty}
      draftWorkspace={verified?.preset_bindings ?? visualPreview?.preset_bindings ?? null} onStageBinding={stagePresetBinding}
      onPreviewBinding={previewPresetBinding}
      initialTargetName={params.get('presetTarget')}
      initialIntent={readPresetIntent(params)}
      initialFieldPath={['/protocol/password', '/protocol/private_key'].includes(params.get('presetField') ?? '')
        ? params.get('presetField') : null}
      onPendingChange={setEditorDirty} />}
    {saved && canEdit && tab === 'advanced' && <BlazeRuntimeControls key={saved.id + ':' + saved.revision}
      url={url} revision={saved.revision} preview={verified ?? visualPreview} blockOpen={state.editorDirty} disabled={protectedJsonDirty || previewing || savingDocument}
      onPending={setEditorDirty} stage={stageEntryChange} />}
    {saved && tab === 'advanced' && <BlazeCoreNativeTemplatesSection
      configId={saved.id} revision={saved.revision} canEdit={canEdit}
      issue={issue} initialTemplate={NATIVE_TEMPLATE_TYPES.find(value => value === params.get('template'))}
      protectedSnapshot={protectedBase} protectedDraft={protectedDraft} draftGraph={verified?.routing_graph ?? visualPreview?.routing_graph ?? null}
      onProtectedSnapshot={acceptProtectedSnapshot} onProtectedDraftChange={editProtectedDraft}
      disableStaging={protectedJsonDirty || previewing}
      onDirtyChange={setEditorDirty} onStageEntryChange={stageEntryChange} />}
  </>
}

function BlazeEditorBody({ state }: { state: BlazeEditorState }) {
  const { loadError, savingDocument, previewing } = state
  return <div className="space-y-4" inert={savingDocument || previewing || undefined} aria-busy={savingDocument || previewing}>
    <BlazeDraftFeedback state={state} />
    {!loadError && <>
      <BlazePrimarySections state={state} />
      <BlazePresetSections state={state} />
    </>}
  </div>
}

function canSaveSharedDocument(state: BlazeEditorState) {
  const { protectedJsonDirty, protectedEntries, protectedBase, saved, canEdit, nameDraft, dirty, editorDirty, previewing } = state
  const protectedReady = !protectedJsonDirty || (!!protectedEntries && protectedBase?.revision === saved?.revision)
  return canEdit && !!nameDraft.trim() && dirty && !editorDirty && !previewing && protectedReady
}

function sharedSession(state: BlazeEditorState): CoreEditorWorkspaceProps['session'] {
  return {
    ...state.history,
    reload: state.canEdit ? state.load : undefined,
    openVersion: state.canEdit ? state.restoreVersion : undefined,
    engine: 'blazecore',
    documentId: state.creating ? null : state.coreId,
    revision: state.saved?.revision ?? null,
    name: state.nameDraft,
    dirty: state.dirty,
    navigationDirty: state.navigationDirty,
    blockInDocumentNavigation: state.editorDirty,
    saving: state.savingDocument || state.applying,
    canSave: canSaveSharedDocument(state),
    onSave: state.saveDocument,
    onDiscard: state.discardDocument,
    onCancel: () => state.navigate(coreConfigurationListUrl()),
  }
}

function sharedAssignments(state: BlazeEditorState) {
  const { canReadNodes, saved, renderAssignments, url, canApply, navigationDirty, savingDocument, loading, setApplying } = state
  if (!saved || !canReadNodes) return null
  return renderAssignments?.({ url, saved, canApply, navigationDirty, savingDocument, loading, onPendingChange: setApplying })
}

export default function SharedDocument({ documentId, renderAssignments, children }: DocumentSourceProps & BlazeCoreEditorAdapterProps) {
  const state = useBlazeEditorState(documentId, renderAssignments)
  const draft = state.revisionConflict ? { ...state, canEdit: false, canApply: false } : state
  const session = sharedSession(draft)
  return children({
    session,
    nameField: sharedNameField(draft),
    navigation: {
      active: state.tab,
      select: state.selectTab,
      blocked: state.editorDirty || session.saving || state.previewing || state.loading || !!state.loadError,
    },
    main: <><BlazeRevisionWarning state={state} /><BlazeEditorBody state={draft} /></>,
    assignments: sharedAssignments(draft),
  })
}
