import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import PageHeader from '@/components/layout/page-header'
import { BlazeCorePresetsSection, type NativePresetWorkspace, type NativePresetAttachPreview } from '@/features/core-editor/components/blaze/blazecore-presets-section'
import { CORE_EDITOR_ADAPTERS } from '@/features/core-editor/kit/core-editor-adapters'
import { EMPTY_BLAZE_DOCUMENT_CHANGES, blazeEditorDocumentPayload, hasBlazeDocumentChanges,
  stageBlazeAntiDpi, stageBlazeDns, stageBlazeRule, stageBlazeEgress, stageBlazeEntry, stageBlazeGroup, stageBlazeInbound,
  stageBlazePresetBinding, stageBlazeRoute,
  type BlazeAntiDpiChange, type BlazeDnsChange, type BlazeRuleChange, type BlazeDocumentChanges, type BlazeEgressChange, type BlazeEntryChange,
  type BlazeGroupChange, type BlazeInboundChange, type BlazeNativeEntryChange,
  type BlazePresetBindingChange, type BlazeRouteChange } from '@/features/core-editor/kit/blaze-document-draft'
import type { NativeWireGuardPeerPresetField } from '@/features/core-editor/kit/native-preset-slots'
import { CoreEditorViewSwitch } from '@/features/core-editor/components/shell/core-editor-view-switch'
import type { BlazeCoreSection } from '@/features/core-editor/kit/core-section-nav'
import { BlazeCoreOutboundsSection } from '@/features/core-editor/components/blaze/blazecore-outbounds-section'
import { BlazeCoreDnsSection, type NativeDnsSnapshot } from '@/features/core-editor/components/blaze/blazecore-dns-section'
import type { NativeRulesSnapshot } from '@/features/core-editor/components/blaze/blazecore-native-rules-section'
import type { NativeAntiDpiOverview } from '@/features/core-editor/components/blaze/blazecore-anti-dpi-section'
import { BlazeCoreNativeTemplatesSection } from '@/features/core-editor/components/blaze/blazecore-native-templates-section'
import { NATIVE_TEMPLATE_TYPES, type NativeTemplateType } from '@/features/nodes/components/native-editor-templates'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { CoreEditorWorkspace } from '@/features/core-editor/components/shell/core-editor-workspace'
import { CoreEditorSectionTabs } from '@/features/core-editor/components/shell/core-section-sidebar'
import { BlazeCoreInboundsSection } from '@/features/core-editor/components/blaze/blazecore-inbounds-section'
import type { NativeInboundSnapshot } from '@/features/core-editor/components/blaze/inbound-list'
import type { NativeRoutingGraph } from '@/features/core-editor/components/blaze/routing-links'
import { BlazeCoreRoutingSection } from '@/features/core-editor/components/blaze/blazecore-routing-section'
import { useAdmin } from '@/hooks/use-admin'
import { $fetch } from '@/service/http'
import { hasPermission } from '@/utils/rbac'

type Saved = {
  id: string
  name: string
  revision: number
  native_summary: { listener_count?: number; names?: string[] }
}
type Assignment = {
  node_uuid: string
  display_name: string
  source_config_revision: number
  profile_revision: number
  applied_revision: number
  status: string
}

const BLAZE_CORE_SECTION_NAV = CORE_EDITOR_ADAPTERS.blazecore.sections

/** BlazeCore uses its native encrypted graph; this page reuses the PasarGuard editor shell, not Xray JSON conversion. */
export default function BlazeCoreEditorAdapter() {
  const { coreId } = useParams<{ coreId: string }>()
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const canEdit = hasPermission(admin, 'cores', 'update')
  const canCreateBlock = hasPermission(admin, 'cores', 'create')
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const [params, setParams] = useSearchParams()
  const tab = BLAZE_CORE_SECTION_NAV.some(item => item.id === params.get('tab') && (item.id !== 'assignments' || canReadNodes))
    ? params.get('tab') as BlazeCoreSection : 'inbounds'
  const [saved, setSaved] = useState<Saved | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [editorDirty, setEditorDirty] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [savingDocument, setSavingDocument] = useState(false)
  const [changes, setChanges] = useState<BlazeDocumentChanges>(EMPTY_BLAZE_DOCUMENT_CHANGES)
  const [protectedOriginal, setProtectedOriginal] = useState<{ revision: number; text: string } | null>(null)
  const [protectedBase, setProtectedBase] = useState<{ revision: number; text: string } | null>(null)
  const [protectedDraft, setProtectedDraft] = useState('[]')
  const [inboundPreview, setInboundPreview] = useState<NativeInboundSnapshot | null>(null)
  const [routingGraphPreview, setRoutingGraphPreview] = useState<NativeRoutingGraph | null>(null)
  const [antiDpiPreview, setAntiDpiPreview] = useState<NativeAntiDpiOverview | null>(null)
  const [dnsPreview, setDnsPreview] = useState<NativeDnsSnapshot | null>(null)
  const [rulesPreview, setRulesPreview] = useState<NativeRulesSnapshot | null>(null)
  const [presetWorkspacePreview, setPresetWorkspacePreview] = useState<NativePresetWorkspace | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const protectedJsonDirty = protectedBase !== null && protectedDraft !== protectedBase.text
  const protectedEntries = useMemo(() => {
    if (!protectedJsonDirty) return null
    try {
      const parsed = CORE_EDITOR_ADAPTERS.blazecore.parseDocument(JSON.parse(protectedDraft))
      return parsed.ok ? parsed.model : null
    } catch { return null }
  }, [protectedJsonDirty, protectedDraft])
  const stagedDirty = hasBlazeDocumentChanges(changes)
  const lastVisualTab = useRef<BlazeCoreSection>('inbounds')
  useEffect(() => { if (tab !== 'advanced') lastVisualTab.current = tab }, [tab])
  const nameTouched = useRef(false)
  const nameDirty = saved !== null && nameDraft !== saved.name
  const dirty = nameDirty || stagedDirty || protectedJsonDirty
  const navigationDirty = dirty || editorDirty || previewing
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [assignmentsLoading, setAssignmentsLoading] = useState(false)
  const [assignmentsError, setAssignmentsError] = useState(false)
  const url = `/api/core-configurations/blazecore/${coreId}`

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const next = await $fetch<Saved>(url)
      setSaved(next)
      setProtectedOriginal(previous => previous?.revision === next.revision ? previous : null)
      setProtectedBase(previous => previous?.revision === next.revision ? previous : null)
      setInboundPreview(null)
      setRoutingGraphPreview(null)
      setAntiDpiPreview(null)
      setDnsPreview(null)
      setRulesPreview(null)
      setPresetWorkspacePreview(null)
      if (!nameTouched.current) setNameDraft(next.name)
    }
    catch { setLoadError(true) }
    finally { setLoading(false) }
  }, [url])
  useEffect(() => { void load() }, [load])

  const refreshAssignments = useCallback(async () => {
    if (!canReadNodes) return
    setAssignmentsLoading(true)
    setAssignmentsError(false)
    try { setAssignments((await $fetch<{ items: Assignment[] }>(`${url}/assignments`)).items) }
    catch { setAssignmentsError(true); setAssignments([]) }
    finally { setAssignmentsLoading(false) }
  }, [canReadNodes, url])
  useEffect(() => { if (tab === 'assignments') void refreshAssignments() }, [tab, refreshAssignments])



  function selectTab(next: string) {
    if (editorDirty || savingDocument || previewing || next === tab) return
    setParams(previous => {
      const query = new URLSearchParams(previous)
      if (next !== 'inbounds') query.set('tab', next)
      else query.delete('tab')
      query.delete('template')
      query.delete('presetTarget')
      query.delete('presetField')
      query.delete('presetKind')
      query.delete('presetPath')
      query.delete('presetHop')
      query.delete('presetSlot')
      query.delete('presetPeer')
      return query
    })
  }

  function openPresetForInbound(entryName: string, fieldPath: '/protocol/password' | '/protocol/private_key') {
    if (!canEdit || protectedJsonDirty || previewing || editorDirty) return
    setParams(previous => {
      const query = new URLSearchParams(previous)
      query.set('tab', 'presets')
      query.set('presetTarget', entryName)
      query.set('presetField', fieldPath)
      query.delete('presetKind')
      query.delete('presetPath')
      query.delete('presetHop')
      query.delete('presetSlot')
      query.delete('template')
      return query
    })
  }

  function openPresetForInboundPeer(entryName: string, peerIndex: number, field: NativeWireGuardPeerPresetField) {
    if (!canEdit || protectedJsonDirty || previewing || editorDirty) return
    setParams(previous => {
      const query = new URLSearchParams(previous)
      query.set('tab', 'presets')
      query.set('presetTarget', entryName)
      query.set('presetKind', 'listener')
      query.set('presetSlot', field)
      query.set('presetPeer', String(peerIndex))
      query.delete('presetField')
      query.delete('presetPath')
      query.delete('presetHop')
      query.delete('template')
      return query
    })
  }

  function openPresetForInboundTls(entryName: string) {
    if (!canEdit || protectedJsonDirty || previewing || editorDirty) return
    setParams(previous => {
      const query = new URLSearchParams(previous)
      query.set('tab', 'presets')
      query.set('presetTarget', entryName)
      query.set('presetKind', 'listener')
      query.set('presetSlot', 'tls.certificate_pair')
      query.delete('presetField')
      query.delete('presetPath')
      query.delete('presetHop')
      query.delete('template')
      return query
    })
  }

  function openPresetForOutbound(
    groupName: string, pathName: string, hopIndex: number,
    field: 'wg.private_key' | 'reality.public_key',
  ) {
    if (!canEdit || protectedJsonDirty || previewing || editorDirty) return
    setParams(previous => {
      const query = new URLSearchParams(previous)
      query.set('tab', 'presets')
      query.set('presetTarget', groupName)
      query.set('presetKind', 'egress')
      query.set('presetPath', pathName)
      query.set('presetHop', String(hopIndex))
      query.set('presetSlot', field)
      query.delete('presetField')
      query.delete('template')
      return query
    })
  }

  function startNativeTemplate(template: NativeTemplateType) {
    if (!canEdit || protectedJsonDirty || previewing || editorDirty) return
    setParams(previous => {
      const query = new URLSearchParams(previous)
      query.set('tab', 'advanced')
      query.set('template', template)
      return query
    })
  }

  const acceptProtectedSnapshot = useCallback((revision: number, text: string) => {
    const snapshot = { revision, text }
    setProtectedOriginal(previous => previous?.revision === revision ? previous : snapshot)
    setProtectedBase(snapshot)
    setProtectedDraft(text)
  }, [])
  const previewDocumentChanges = useCallback(async (nextChanges: BlazeDocumentChanges, failureKey = 'nativeError'): Promise<boolean> => {
    if (!saved || !canEdit || previewing) return false
    if (protectedJsonDirty) {
      toast.error(tr('draftJsonConflict'))
      return false
    }
    setPreviewing(true)
    try {
      const preview = await $fetch<{
        revision: number
        base_protected_entries: Record<string, unknown>[]
        protected_entries: Record<string, unknown>[]
        inbounds: NativeInboundSnapshot
        routing_graph: NativeRoutingGraph
        anti_dpi: NativeAntiDpiOverview
        dns: NativeDnsSnapshot
        routing_rules: NativeRulesSnapshot
        preset_bindings: NativePresetWorkspace
      }>(url + '/editor-document/preview', {
        method: 'POST',
        body: blazeEditorDocumentPayload(saved.revision, null, nextChanges, null),
      })
      const baseText = JSON.stringify(preview.base_protected_entries, null, 2)
      const draftText = JSON.stringify(preview.protected_entries, null, 2)
      setChanges(nextChanges)
      setProtectedOriginal(previous => previous?.revision === preview.revision
        ? previous : { revision: preview.revision, text: baseText })
      setProtectedBase({ revision: preview.revision, text: draftText })
      setProtectedDraft(draftText)
      setInboundPreview(preview.inbounds)
      setRoutingGraphPreview(preview.routing_graph)
      setAntiDpiPreview(preview.anti_dpi)
      setDnsPreview(preview.dns)
      setRulesPreview(preview.routing_rules)
      setPresetWorkspacePreview(preview.preset_bindings)
      return true
    } catch (reason) {
      const status = (reason as { status?: number }).status
      toast.error(status === 409 ? tr('nativeConflict')
        : status === 422 ? tr(failureKey) : tr('nativeError'))
      return false
    } finally { setPreviewing(false) }
  }, [saved, canEdit, previewing, protectedJsonDirty, url, tr])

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
  const stageEntryRemove = useCallback((change: BlazeNativeEntryChange) =>
    previewDocumentChanges(stageBlazeEntry(changes, change), 'nativeEntryRemoveBlocked'), [previewDocumentChanges, changes])
  const stageEntryChange = useCallback((change: BlazeEntryChange) =>
    previewDocumentChanges(stageBlazeEntry(changes, change)), [previewDocumentChanges, changes])
  const stageEgress = useCallback((change: BlazeEgressChange) =>
    previewDocumentChanges(stageBlazeEgress(changes, change)), [previewDocumentChanges, changes])
  const stageRule = useCallback((change: BlazeRuleChange) =>
    previewDocumentChanges(stageBlazeRule(changes, change)), [previewDocumentChanges, changes])
  const stageDns = useCallback((change: BlazeDnsChange) =>
    previewDocumentChanges(stageBlazeDns(changes, change)), [previewDocumentChanges, changes])
  const stageAntiDpi = useCallback((change: BlazeAntiDpiChange) =>
    previewDocumentChanges(stageBlazeAntiDpi(changes, change), 'antiDpiFailed'), [previewDocumentChanges, changes])
  const stagePresetBinding = useCallback((change: BlazePresetBindingChange) =>
    previewDocumentChanges(stageBlazePresetBinding(changes, change), 'presetPreviewRejected'), [previewDocumentChanges, changes])
  const previewPresetBinding = useCallback(async (
    change: Extract<BlazePresetBindingChange, { operation: 'preset_binding_attach' }>,
  ): Promise<NativePresetAttachPreview | null> => {
    if (!saved || !canEdit || previewing || protectedJsonDirty) return null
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
      toast.error((reason as { status?: number }).status === 409
        ? tr('presetConflict') : tr('presetPreviewRejected'))
      return null
    } finally { setPreviewing(false) }
  }, [saved, canEdit, previewing, protectedJsonDirty, url, changes, tr])

  function discardDocument() {
    if (!saved || savingDocument || previewing || editorDirty) return
    setNameDraft(saved.name)
    nameTouched.current = false
    setChanges(EMPTY_BLAZE_DOCUMENT_CHANGES)
    setProtectedBase(protectedOriginal)
    setProtectedDraft(protectedOriginal?.text ?? '[]')
    setInboundPreview(null)
    setRoutingGraphPreview(null)
    setAntiDpiPreview(null)
    setPresetWorkspacePreview(null)
  }

  async function saveDocument() {
    if (!saved || !dirty || !canEdit || editorDirty || savingDocument || previewing) return
    if (!nameDraft.trim()) { toast.error(tr('pageNameRequired')); return }
    if (protectedJsonDirty && (protectedBase?.revision !== saved.revision || !protectedEntries)) {
      toast.error(tr('nativeInvalidJsonToast'))
      return
    }
    setSavingDocument(true)
    try {
      const updated = await $fetch<Saved>(url + '/editor-document', {
        method: 'PUT', body: blazeEditorDocumentPayload(saved.revision,
          nameDirty ? nameDraft.trim() : null, changes, protectedJsonDirty ? protectedEntries : null),
      })
      nameTouched.current = false
      setChanges(EMPTY_BLAZE_DOCUMENT_CHANGES)
      setProtectedOriginal(null)
      setProtectedBase(null)
      setProtectedDraft('[]')
      setInboundPreview(null)
      setRoutingGraphPreview(null)
      setAntiDpiPreview(null)
      setDnsPreview(null)
      setRulesPreview(null)
      setPresetWorkspacePreview(null)
      setSaved({ ...saved, ...updated })
      setNameDraft(updated.name)
      toast.success(tr('documentSaved'))
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409
        ? tr('nativeConflict') : tr('nativeError'))
    } finally { setSavingDocument(false) }
  }

  const header = <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
    <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
      <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={t('back', { defaultValue: 'Назад' })}
        onClick={() => navigate('/nodes/cores?engine=blazecore')}><ArrowLeft className="size-5" /></Button>
      <div className="grid min-w-0 flex-1 max-w-2xl grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:gap-3">
        <Input aria-label={t('coreConfigModal.namePlaceholder', { defaultValue: 'Название Core' })}
          className="h-10 font-medium" value={nameDraft} maxLength={128} disabled={!canEdit || savingDocument || !saved}
          placeholder={saved ? saved.name : tr('pageFallbackName')}
          onChange={event => { nameTouched.current = event.target.value !== saved?.name; setNameDraft(event.target.value) }} />
        <Badge variant="outline" className="h-10 shrink-0 px-3 text-xs">BlazeCore</Badge>
      </div>
    </div>
  </div>

  const headers: Record<BlazeCoreSection, { title: string; description: string }> = {
    inbounds: { title: 'coreEditor.section.inbounds', description: 'coreEditor.blaze.inboundsHint' },
    outbounds: { title: 'coreEditor.section.outbounds', description: 'coreEditor.blaze.outboundsHint' },
    routing: { title: 'coreEditor.section.routing', description: 'coreEditor.blaze.routingHint' },
    dns: { title: 'coreEditor.section.dns', description: 'coreEditor.blaze.nativeDnsDescription' },
    presets: { title: 'coreEditor.section.presets', description: 'coreEditor.blaze.presetsHint' },
    advanced: { title: 'coreEditor.section.advanced', description: 'coreEditor.blaze.advancedHint' },
    assignments: { title: 'coreEditor.blaze.assignments', description: 'coreEditor.blaze.assignmentsHint' },
  }
  const currentHeader = headers[tab]

  const main = <div className="space-y-4" inert={savingDocument || previewing || undefined} aria-busy={savingDocument || previewing}>
    {loadError && <div role="alert" className="space-y-3 rounded-md border border-destructive/40 p-4 text-sm">
      <p>{tr('pageLoadError')}</p>
      <Button type="button" variant="outline" size="sm" onClick={() => void load()}>{tr('pageRetry')}</Button>
    </div>}
    {loading && !saved && <p role="status" className="text-sm text-muted-foreground">{tr('pageLoading')}</p>}
    {saved && !loadError && tab === 'inbounds' && <BlazeCoreInboundsSection key={saved.id} configId={saved.id}
      sourceRevision={saved.revision} nativeSummary={saved.native_summary} canEdit={canEdit}
      disableImmediateWrites={dirty || previewing} disableStaging={protectedJsonDirty || previewing}
      draftSnapshot={inboundPreview} protectedEntries={protectedEntries}
      protectedSnapshot={protectedBase} protectedDraft={protectedDraft}
      onProtectedSnapshot={acceptProtectedSnapshot} onProtectedDraftChange={setProtectedDraft}
      onStageInbound={stageInbound} onStageEntryRemove={stageEntryRemove}
      onDirtyChange={setEditorDirty} onCreateTemplate={startNativeTemplate}
      onBindPreset={openPresetForInbound} onBindTlsPreset={openPresetForInboundTls}
      onBindWgPeerPreset={openPresetForInboundPeer} />}
    {saved && !loadError && tab === 'outbounds' && <BlazeCoreOutboundsSection
      configId={saved.id} sourceRevision={saved.revision} canEdit={canEdit}
      onCreateTemplate={startNativeTemplate} onNavigateRouting={() => selectTab('routing')}
      onNavigatePresets={openPresetForOutbound}
      disableImmediateWrites={dirty || previewing} disableStaging={protectedJsonDirty || previewing}
      draftGraph={routingGraphPreview} draftAntiDpi={antiDpiPreview} stagedGroupPolicies={changes.groups}
      onStageGroupPolicy={stageGroup} onStageEntryRemove={stageEntryRemove}
      onStageEgress={stageEgress} onStageAntiDpi={stageAntiDpi} onDirtyChange={setEditorDirty} />}
    {saved && !loadError && tab === 'dns' && <BlazeCoreDnsSection
      configId={saved.id} revision={saved.revision} canEdit={canEdit}
      draftSnapshot={dnsPreview} onStageDns={stageDns} onDirtyChange={setEditorDirty} />}
    {saved && !loadError && tab === 'routing' && <BlazeCoreRoutingSection key={saved.id}
      configId={saved.id} revision={saved.revision} canEdit={canEdit} saving={savingDocument}
      draftGraph={routingGraphPreview} draftRules={rulesPreview} onNavigateOutbounds={() => selectTab('outbounds')}
      stagedRoutes={changes.routing} onStageRoute={stageRoute} onStageRule={stageRule}
      onDirtyChange={setEditorDirty} />}
    {saved && !loadError && tab === 'presets' && <BlazeCorePresetsSection
      configId={saved.id} revision={saved.revision} canEdit={canEdit} canCreateBlock={canCreateBlock} documentDirty={dirty}
      draftWorkspace={presetWorkspacePreview} onStageBinding={stagePresetBinding}
      onPreviewBinding={previewPresetBinding}
      initialTargetName={params.get('presetTarget')}
      initialIntent={params.get('presetTarget') && params.get('presetKind') === 'listener' &&
        (params.get('presetSlot') === 'wg.peer_public_key' || params.get('presetSlot') === 'wg.pre_shared_key') &&
        /^(0|[1-9]\d*)$/.test(params.get('presetPeer') ?? '') && Number(params.get('presetPeer')) < 32
        ? { name: params.get('presetTarget')!, kind: 'listener',
            peerIndex: Number(params.get('presetPeer')), field: params.get('presetSlot')! }
        : params.get('presetTarget') && params.get('presetKind') === 'listener' &&
        params.get('presetSlot') === 'tls.certificate_pair'
        ? { name: params.get('presetTarget')!, kind: 'listener', field: 'tls.certificate_pair' }
        : params.get('presetTarget') && params.get('presetKind') === 'egress' &&
        params.get('presetPath') && params.get('presetSlot') &&
        /^(0|[1-9]\d*)$/.test(params.get('presetHop') ?? '') && Number(params.get('presetHop')) < 3
        ? { name: params.get('presetTarget')!, kind: 'egress',
            pathName: params.get('presetPath')!, hopIndex: Number(params.get('presetHop')),
            field: params.get('presetSlot')! } : null}
      initialFieldPath={['/protocol/password', '/protocol/private_key'].includes(params.get('presetField') ?? '')
        ? params.get('presetField') : null}
      onPendingChange={setEditorDirty} />}
    {saved && !loadError && tab === 'advanced' && <BlazeCoreNativeTemplatesSection
      configId={saved.id} revision={saved.revision} canEdit={canEdit}
      initialTemplate={NATIVE_TEMPLATE_TYPES.find(value => value === params.get('template'))}
      protectedSnapshot={protectedBase} protectedDraft={protectedDraft} draftGraph={routingGraphPreview}
      onProtectedSnapshot={acceptProtectedSnapshot} onProtectedDraftChange={setProtectedDraft}
      disableStaging={protectedJsonDirty || previewing}
      onDirtyChange={setEditorDirty} onStageEntryChange={stageEntryChange} />}
    {saved && !loadError && tab === 'assignments' && canReadNodes && <section className="space-y-3" aria-label="Использование конфигурации">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{tr('pageAssignedTitle')}</h2>
        <Button type="button" size="sm" variant="outline" disabled={assignmentsLoading} onClick={() => void refreshAssignments()}>{tr('pageAssignedReload')}</Button>
      </div>
      {assignmentsLoading && <p role="status" className="text-sm text-muted-foreground">{tr('pageAssignedLoading')}</p>}
      {assignmentsError && <p role="alert" className="text-sm text-destructive">{tr('pageAssignedError')}</p>}
      {!assignmentsLoading && !assignmentsError && assignments.length === 0 && <p className="rounded-md border p-4 text-sm text-muted-foreground">{tr('pageAssignedEmpty')}</p>}
      {!assignmentsLoading && !assignmentsError && assignments.map(item => <div key={item.node_uuid} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
        <Link className="break-words font-medium text-primary hover:underline" to={`/nodes/registry/${item.node_uuid}`}>{item.display_name}</Link>
        <span className="text-xs text-muted-foreground">{tr('pageAssignmentRevision', { version: item.source_config_revision, applied: item.applied_revision, profile: item.profile_revision, status: item.status })}</span>
      </div>)}
    </section>}
  </div>

  return <>
    <CoreEditorWorkspace header={header}
      sectionHeader={<PageHeader title={currentHeader.title} description={currentHeader.description}
        className="flex-wrap gap-x-3 gap-y-2 py-2.5 sm:gap-4 sm:py-4 md:pt-6" />}
      tabs={<CoreEditorSectionTabs
        active={tab} onSelect={selectTab} label={t('coreEditor.section.label', { defaultValue: 'Раздел редактора' })}
        modeSwitch={<CoreEditorViewSwitch mode={tab === 'advanced' ? 'json' : 'visual'} fragments
          disabled={editorDirty || loading || savingDocument || previewing}
          onChange={next => selectTab(next === 'json' ? 'advanced' : lastVisualTab.current)} />}
        items={BLAZE_CORE_SECTION_NAV.filter(item => item.id !== 'assignments' || canReadNodes).map(item => ({
          id: item.id, label: t(item.labelKey, { defaultValue: item.defaultLabel }), icon: item.icon,
          disabled: editorDirty && item.id !== tab,
        }))}
      />}
      main={<>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{saved ? tr('nativeVersion', { revision: saved.revision }) : tr('pageFallbackName')}</span>
          <Button type="button" variant="ghost" size="sm" disabled={loading || navigationDirty || savingDocument || previewing}
            onClick={() => void load()}><RefreshCw className="me-2 size-4" aria-hidden />{tr('routeReload')}</Button>
        </div>
        {main}
      </>}
      session={{
        engine: 'blazecore',
        documentId: coreId ?? null,
        revision: saved?.revision ?? null,
        name: nameDraft,
        dirty,
        navigationDirty,
        blockInDocumentNavigation: editorDirty,
        saving: savingDocument,
        canSave: canEdit && dirty && !editorDirty && !previewing && (!protectedJsonDirty ||
          (!!protectedEntries && protectedBase?.revision === saved?.revision)),
        onSave: () => { void saveDocument() },
        onDiscard: discardDocument,
        onCancel: () => navigate('/nodes/cores?engine=blazecore'),
      }}
      idleFooter={<div className="border-t px-4 py-3 text-xs text-muted-foreground">
        {tr('pageSaveNotice')}
      </div>}
    />

  </>
}
