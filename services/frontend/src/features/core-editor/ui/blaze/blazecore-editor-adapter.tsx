import { useState, type ComponentProps } from 'react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { coreConfigurationListUrl } from '@/entities/core-config'
import { useBlazeEditorState, type BlazeCoreEditorAdapterProps } from '../../model/blaze/use-blaze-editor-state'
import { useBlazeJson } from './blaze-preview'
import type { CoreEditorWorkspaceProps, DocumentSourceProps, EditorPanels } from '../shell/core-editor-workspace'
import { BlazeCoreAntiDpiSection } from './blazecore-anti-dpi-section'
import { BlazeCorePresetsSection } from './blazecore-presets-section'
import { BlazeCoreOutboundsSection } from './blazecore-outbounds-section'
import { BlazeCertificateNames, BlazeRuntimeControls } from './runtime-controls'
import { BlazeCoreDnsSection } from './blazecore-dns-section'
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
  const { tr, loadError, load, loading, saved } = state
  return <>
    {loadError && <div role="alert" data-testid={loadError === 'unsupported-document' ? 'blaze-unsupported-document' : undefined}
      className="space-y-3 rounded-md border border-destructive/40 p-4 text-sm">
      <p>{tr(loadError === 'unsupported-document' ? 'pageUnsupportedDocument' : 'pageLoadError')}</p>
      <Button type="button" variant="outline" size="sm" onClick={() => void load()}>{tr('pageRetry')}</Button>
    </div>}
    {loading && !saved && <p role="status" className="text-sm text-muted-foreground">{tr('pageLoading')}</p>}
  </>
}

function BlazeInboundEditor({ state }: { state: BlazeEditorState }) {
  const { saved, canEdit, dirty, previewing, visualPreview, stageInbound, stageEntryChange, stageEntryRemove, stageBulkRemove, setEditorDirty,
    openPreset } = state
  if (!saved) return null
  return <BlazeCoreInboundsSection key={saved.id} configId={saved.id}
      sourceRevision={saved.revision} nativeSummary={visualPreview?.native_summary ?? saved.native_summary} canEdit={canEdit}
      disableImmediateWrites={dirty || previewing} disableStaging={previewing}
      draftSnapshot={visualPreview?.inbounds ?? null} targetDocument={visualPreview?.document}
      onBindRealityPreset={(target, index, slot) => openPreset({ kind: 'listener-reality', target, index, slot })}
      onStageInbound={stageInbound} onStageEndpoint={stageEntryChange} onStageEntryRemove={stageEntryRemove} onBulkRemove={stageBulkRemove}
      onDirtyChange={setEditorDirty}
      onBindPreset={(target, field) => openPreset({ kind: 'inbound-secret', target, field })}
      onBindTlsPreset={target => openPreset({ kind: 'listener-tls', target })}
      onBindWgPeerPreset={(target, peer, slot) => openPreset({ kind: 'listener-peer', target, peer, slot })} />
}

function SharedEgress({ state, tab }: { state: BlazeEditorState; tab: 'outbounds' | 'chains' | 'balancers' }) {
  const { saved, canEdit, dirty, previewing, visualPreview, stageEntryChange, stageEntryRemove, stageBulkRemove,
    setEditorDirty, openPreset, selectTab, changes, stageGroup, stageEgress, stageAntiDpi } = state
  if (!saved) return null
  return <BlazeCoreOutboundsSection tab={tab}
      configId={saved.id} sourceRevision={saved.revision} canEdit={canEdit}
      onNavigateRouting={() => selectTab('routing')}
      onNavigatePresets={(target, path, hop, slot) => openPreset({ kind: 'egress-hop', target, path, hop, slot })}
      disableImmediateWrites={dirty || previewing} disableStaging={previewing}
      draftGraph={visualPreview?.routing_graph ?? null} draftAntiDpi={visualPreview?.anti_dpi ?? null} stagedGroupPolicies={changes.groups}
      onStageGroupPolicy={stageGroup} onStageEndpoint={stageEntryChange} onStageEntryRemove={stageEntryRemove} onBulkRemove={stageBulkRemove}
      onStageEgress={stageEgress} onStageAntiDpi={stageAntiDpi} onDirtyChange={setEditorDirty} />
}

function SharedRouting({ state }: { state: BlazeEditorState }) {
  const { saved, canEdit, previewing, visualPreview, stageEntryChange, setEditorDirty, selectTab, changes,
    stageAntiDpi, savingDocument, stageRoute, stageRule } = state
  if (!saved) return null
  return <BlazeCoreRoutingSection key={saved.id}
    configId={saved.id} revision={saved.revision} canEdit={canEdit} saving={savingDocument || previewing}
    draftAntiDpi={visualPreview?.anti_dpi ?? null} onStageAntiDpi={stageAntiDpi}
    draftGraph={visualPreview?.routing_graph ?? null} draftRules={visualPreview?.routing_rules ?? null} onNavigateOutbounds={() => selectTab('outbounds')}
    stagedRoutes={changes.routing} onStagePolicy={stageEntryChange} onStageRoute={stageRoute} onStageRule={stageRule}
    onDirtyChange={setEditorDirty} />
}

function sharedPanels(state: BlazeEditorState): EditorPanels | null {
  const { saved, canEdit, visualPreview, setEditorDirty, stageDns } = state
  if (!saved || state.loadError) return null
  return {
    inbounds: <BlazeInboundEditor state={state} />,
    outbounds: <SharedEgress state={state} tab="outbounds" />,
    chains: <SharedEgress state={state} tab="chains" />,
    balancers: <SharedEgress state={state} tab="balancers" />,
    dns: <BlazeCoreDnsSection
      configId={saved.id} revision={saved.revision} canEdit={canEdit}
      draftSnapshot={visualPreview?.dns ?? null} onStageDns={stageDns} onDirtyChange={setEditorDirty} />,
    routing: <SharedRouting state={state} />,
    presets: <SharedPresets state={state} />,
    assignments: <RuntimeOptions state={state} />,
  }
}

function boundedQueryIndex(params: URLSearchParams, key: string, limit: number): number | undefined {
  const value = params.get(key) ?? ''
  if (!/^(0|[1-9]\d*)$/.test(value)) return undefined
  const index = Number(value)
  return index < limit ? index : undefined
}

function listenerPresetIntent(params: URLSearchParams, name: string, field: string): ComponentProps<typeof BlazeCorePresetsSection>['initialIntent'] {
  const kind = 'listener'
  if (field === 'tls.certificate_pair') return { name, kind, field }
  if (['reality.private_key', 'reality.material', 'reality.short_ids'].includes(field)) {
    const targetIndex = boundedQueryIndex(params, 'presetIndex', 256)
    return targetIndex !== undefined ? { name, kind, field, targetIndex } : null
  }
  const peerIndex = boundedQueryIndex(params, 'presetPeer', 32)
  return peerIndex !== undefined && (field === 'wg.peer_public_key' || field === 'wg.pre_shared_key')
    ? { name, kind, field, peerIndex } : null
}

function readPresetIntent(params: URLSearchParams): ComponentProps<typeof BlazeCorePresetsSection>['initialIntent'] {
  const name = params.get('presetTarget')
  const kind = params.get('presetKind')
  const field = params.get('presetSlot')
  if (!name || !field) return null
  if (kind === 'listener') return listenerPresetIntent(params, name, field)
  if (kind !== 'egress') return null
  const pathName = params.get('presetPath')
  const hopIndex = boundedQueryIndex(params, 'presetHop', 3)
  return pathName && hopIndex !== undefined ? { name, kind, field, pathName, hopIndex } : null
}

function AntiDpiProfiles({ state }: { state: BlazeEditorState }) {
  const [open, setOpen] = useState(false)
  const { saved, canEdit, tr, previewing, editorDirty, visualPreview, stageAntiDpi, setEditorDirty } = state
  if (!saved || !canEdit) return null
  return <>
    <Button size="sm" variant="outline" disabled={previewing || editorDirty}
      onClick={() => setOpen(true)}>{tr('antiDpiCatalog')}</Button>
    {open && <BlazeCoreAntiDpiSection mode="profiles" configId={saved.id} revision={saved.revision}
      canEdit={canEdit} onClose={() => setOpen(false)} draftOverview={visualPreview?.anti_dpi ?? null}
      onStage={stageAntiDpi} onDirtyChange={setEditorDirty} />}
  </>
}

function SharedPresets({ state }: { state: BlazeEditorState }) {
  const { saved, params, canEdit, canCreateBlock, dirty, visualPreview, stagePresetBinding,
    previewPresetBinding, setEditorDirty, url } = state
  return <>
    <AntiDpiProfiles state={state} />
    {saved && <BlazeCorePresetsSection
      configId={saved.id} revision={saved.revision} canEdit={canEdit} canCreateBlock={canCreateBlock} documentDirty={dirty}
      draftWorkspace={visualPreview?.preset_bindings ?? null} onStageBinding={stagePresetBinding}
      onPreviewBinding={previewPresetBinding}
      initialTargetName={params.get('presetTarget')}
      initialIntent={readPresetIntent(params)}
      initialFieldPath={['/protocol/password', '/protocol/private_key'].includes(params.get('presetField') ?? '')
        ? params.get('presetField') : null}
      onPendingChange={setEditorDirty} />}
    {saved && canEdit && !state.creating && <BlazeCertificateNames
      url={url} revision={saved.revision} preview={visualPreview} />}
    {state.creating && <RuntimeOptions state={state} />}
  </>
}

function RuntimeOptions({ state }: { state: BlazeEditorState }) {
  const { saved, canEdit, url, visualPreview, previewing, savingDocument, setEditorDirty, stageEntryChange } = state
  if (!saved || !canEdit) return null
  return <BlazeRuntimeControls key={saved.id + ':' + saved.revision}
    url={url} revision={saved.revision} preview={visualPreview} blockOpen={state.editorDirty} disabled={previewing || savingDocument}
    onPending={setEditorDirty} stage={stageEntryChange} />
}

function canSaveSharedDocument(state: BlazeEditorState) {
  const { canEdit, nameDraft, dirty, editorDirty, previewing } = state
  return canEdit && !!nameDraft.trim() && dirty && !editorDirty && !previewing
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
  const json = useBlazeJson(draft)
  return children({
    json,
    session,
    nameField: sharedNameField(draft),
    navigation: {
      active: state.tab,
      select: state.selectTab,
      blocked: state.editorDirty || session.saving || state.previewing || state.loading || !!state.loadError,
    },
    panels: sharedPanels(draft),
    busy: state.previewing,
    feedback: <><BlazeRevisionWarning state={state} /><BlazeDraftFeedback state={draft} /></>,
    assignments: sharedAssignments(draft),
  })
}
