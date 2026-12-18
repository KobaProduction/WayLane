import type { ComponentProps } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import PageHeader from '@/shared/ui/page-header'
import { NATIVE_TEMPLATE_TYPES } from '@/entities/core-config'
import { getCoreEditorAdapter } from '../../lib/core-editor-adapters'
import { emptyProjection } from '../../lib/blaze-protected-file'
import type { BlazeCoreSection } from '../../lib/core-section-nav'
import { BLAZE_CORE_SECTION_NAV, useBlazeEditorState, type BlazeCoreEditorAdapterProps } from '../../model/blaze/use-blaze-editor-state'
import { ConfigDiffPanel } from '../shared/config-diff-panel'
import { CoreEditorWorkspace } from '../shell/core-editor-workspace'
import { CoreEditorSectionTabs } from '../shell/core-section-sidebar'
import { CoreEditorViewSwitch } from '../shell/core-editor-view-switch'
import { BlazeCorePresetsSection } from './blazecore-presets-section'
import { BlazeCoreOutboundsSection } from './blazecore-outbounds-section'
import { BlazeRuntimeControls } from './runtime-controls'
import { BlazeCoreDnsSection } from './blazecore-dns-section'
import { BlazeCoreNativeTemplatesSection } from './blazecore-native-templates-section'
import { BlazeCoreInboundsSection } from './blazecore-inbounds-section'
import { BlazeCoreRoutingSection } from './blazecore-routing-section'

export type { BlazeCoreEditorAdapterProps } from '../../model/blaze/use-blaze-editor-state'

type BlazeEditorState = ReturnType<typeof useBlazeEditorState>

function BlazeEditorHeader({ state }: { state: BlazeEditorState }) {
  const { t, tr, navigate, nameDraft, canEdit, savingDocument, saved, creating, nameTouched, setNameDraft } = state
  return <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
    <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
      <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={t('back', { defaultValue: 'Назад' })}
        onClick={() => navigate('/nodes/cores?engine=blazecore')}><ArrowLeft className="size-5" /></Button>
      <div className="grid min-w-0 flex-1 max-w-2xl grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:gap-3">
        <Input aria-label={t('coreConfigModal.namePlaceholder', { defaultValue: 'Название Core' })}
          className="h-10 font-medium" value={nameDraft} maxLength={128} disabled={!canEdit || savingDocument || !saved}
          placeholder={creating ? t('coreConfigModal.namePlaceholder') : saved?.name || tr('pageFallbackName')}
          onChange={event => { nameTouched.current = event.target.value !== saved?.name; setNameDraft(event.target.value) }} />
        <Badge variant="outline" className="h-10 shrink-0 px-3 text-xs">BlazeCore</Badge>
      </div>
    </div>
  </div>


}

const sectionHeaders: Record<BlazeCoreSection, { title: string; description: string }> = {
    inbounds: { title: 'coreEditor.section.inbounds', description: 'coreEditor.blaze.inboundsHint' },
    outbounds: { title: 'coreEditor.section.outbounds', description: 'coreEditor.blaze.outboundsHint' },
    routing: { title: 'coreEditor.section.routing', description: 'coreEditor.blaze.routingHint' },
    dns: { title: 'coreEditor.section.dns', description: 'coreEditor.blaze.nativeDnsDescription' },
    presets: { title: 'coreEditor.section.presets', description: 'coreEditor.blaze.presetsHint' },
    advanced: { title: 'coreEditor.section.advanced', description: 'coreEditor.blaze.advancedHint' },
    assignments: { title: 'coreEditor.blaze.assignments', description: 'coreEditor.blaze.assignmentsHint' },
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
    previewing, stageEntryChange, canReadNodes, visitedAssignments, renderAssignments, url, navigationDirty, canApply, savingDocument,
    loading, setApplying } = state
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
    {saved && canReadNodes && (tab === 'assignments' || visitedAssignments) &&
      <div hidden={tab !== 'assignments'}>
        {renderAssignments?.({ url, saved, canApply, navigationDirty, savingDocument, loading, onPendingChange: setApplying })}
      </div>}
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

export default function BlazeCoreEditorAdapter({ documentId, renderAssignments }: BlazeCoreEditorAdapterProps & { documentId: string }) {
  const state = useBlazeEditorState(documentId, renderAssignments)
  const { t, tab, selectTab, editorDirty, loading, savingDocument, previewing, lastVisualTab, canReadNodes, history, canEdit, load,
    creating, coreId, saved, nameDraft, dirty, navigationDirty, applying, protectedJsonDirty, protectedEntries, protectedBase,
    saveDocument, discardDocument, navigate, restoreVersion } = state
  const currentHeader = sectionHeaders[tab]
  return <>
    <CoreEditorWorkspace header={<BlazeEditorHeader state={state} />}
      sectionHeader={<PageHeader title={currentHeader.title} description={currentHeader.description}
        className="flex-wrap gap-x-3 gap-y-2 py-2.5 sm:gap-4 sm:py-4 md:pt-6" />}
      tabs={<CoreEditorSectionTabs
        active={tab} onSelect={selectTab} label={t('coreEditor.section.label', { defaultValue: 'Раздел редактора' })}
        modeSwitch={<CoreEditorViewSwitch mode={tab === 'advanced' ? 'json' : 'visual'}
          fragments={getCoreEditorAdapter('blazecore').capabilities.advancedMode === 'guarded-document-and-fragments'}
          disabled={editorDirty || loading || savingDocument || previewing}
          onChange={next => selectTab(next === 'json' ? 'advanced' : lastVisualTab.current)} />}
        items={BLAZE_CORE_SECTION_NAV.filter(item => item.id !== 'assignments' || canReadNodes).map(item => ({
          id: item.id, label: t(item.labelKey, { defaultValue: item.defaultLabel }), icon: item.icon,
          disabled: editorDirty && item.id !== tab,
        }))}
      />}
      main={<BlazeEditorBody state={state} />}
      session={{
        ...history,
        reload: canEdit ? load : undefined,
        openVersion: canEdit ? restoreVersion : undefined,
        engine: 'blazecore',
        documentId: creating ? null : coreId,
        saveLabel: creating ? t('create') : undefined,
        revision: saved?.revision ?? null,
        name: nameDraft,
        dirty,
        navigationDirty,
        blockInDocumentNavigation: editorDirty,
        saving: savingDocument || applying,
        canSave: canEdit && !!nameDraft.trim() && dirty && !editorDirty && !previewing && (!protectedJsonDirty ||
          (!!protectedEntries && protectedBase?.revision === saved?.revision)),
        onSave: () => { void saveDocument() },
        onDiscard: discardDocument,
        onCancel: () => navigate('/nodes/cores?engine=blazecore'),
      }}
    />

  </>
}
