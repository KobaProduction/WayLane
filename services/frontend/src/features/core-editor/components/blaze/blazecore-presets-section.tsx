import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { $fetch } from '@/service/http'
import { CoreTlsResourceList, useCoreTlsResourceCatalog, type CoreTlsResource } from '@/features/core-editor/components/shared/core-tls-resource-catalog'
import { nativePresetTargetShortcuts, nativePresetExpectedShape, nativePresetShapeCompatible, type NativePresetPlacement } from '@/features/core-editor/kit/blaze-native-preset-targets'
import { matchNativePresetSlot, matchNativePresetTarget, slotSupportsPlacement, type NativePresetIntent, type NativePresetTarget, type NativePresetValueShape } from '@/features/core-editor/kit/native-preset-slots'
import { validNativePresetPointer } from '@/features/nodes/components/composable-preset-insertion'
import type { BlazePresetBindingChange } from '@/features/core-editor/kit/blaze-document-draft'

type PresetCandidate = {
  id: string
  name: string
  kind: string
  engine: 'any' | 'xray' | 'blazecore' | 'wg'
  revision: number
  compatible: boolean
  reason: 'engine_mismatch' | 'unsupported_kind' | 'already_bound' | null
  overlay_compatible: boolean
  overlay_reason: 'engine_mismatch' | 'already_bound' | null
  value_shape?: NativePresetValueShape
}
type Bound = {
  block_id: string
  name: string
  kind: string
  engine: string
  pinned_revision: number | null
  current_revision: number
  stale: boolean
  insertion_mode: 'append' | 'replace' | 'merge' | 'concat'
  target_pointer: string | null
}
export type NativePresetWorkspace = { config_id: string; revision: number; candidates: PresetCandidate[]; bindings: Bound[];
  targets: NativePresetTarget[] }
export type NativePresetAttachPreview = {
  config_id: string
  core_revision: number
  block_id: string
  block_revision: number
  block_name: string
  kind: string
  added_entries: Array<{ name: string; kind: string }>
  insertion_mode: 'append' | 'replace' | 'merge' | 'concat'
  target_pointer: string | null
  runtime_state: 'not_queued'
  requires_manual_node_apply: true
}

/** A binding selector inside the original PasarGuard editor, not another catalog.
 * Secret-bearing block bodies remain encrypted and never enter browser state. */
export function BlazeCorePresetsSection({ configId, revision, canEdit, draftWorkspace, onStageBinding,
  onPreviewBinding, onPendingChange, initialTargetName, initialFieldPath, initialIntent, canCreateBlock, documentDirty }: {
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
}) {
  const { t } = useTranslation()
  const tx = (key: string) => t(`nodes.presets.blocks.${key}`)
  const tr = (key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values)
  const [savedWorkspace, setSavedWorkspace] = useState<NativePresetWorkspace | null>(null)
  const workspace = draftWorkspace ?? savedWorkspace
  const { resources: certificates, loading: tlsLoading, error: tlsError,
    refresh: refreshTls } = useCoreTlsResourceCatalog()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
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
  const request = useRef(0)
  const appliedInitialTarget = useRef<string | null>(null)
  const endpoint = `/api/core-configurations/blazecore/${configId}/preset-bindings`
  const isOverlay = placement !== 'append'
  const pointerReady = !isOverlay || validNativePresetPointer(targetPointer.trim())
  const serverStale = !workspace || workspace.revision !== revision
  const workspaceReady = !!draftWorkspace || (!loading && !error)
  const canMutate = canEdit && !serverStale && workspaceReady && !pending && !previewLoading && !tlsPreparing
  const canPrepareTlsBlock = canMutate && canCreateBlock && !documentDirty

  const refresh = useCallback(async () => {
    const current = ++request.current
    setLoading(true)
    setError(false)
    setPreview(null)
    try {
      const bindings = await $fetch<NativePresetWorkspace>(endpoint, { retry: 0 })
      if (current !== request.current) return
      setSavedWorkspace(bindings)
    } catch { if (current === request.current) { setError(true); setSavedWorkspace(null) } }
    finally { if (current === request.current) setLoading(false) }
  }, [endpoint])

  useEffect(() => { void refresh(); return () => { request.current += 1 } }, [refresh, revision])
  useEffect(() => {
    if (!workspace) return
    const intent = initialIntent ?? (initialTargetName && initialFieldPath ? {
      name: initialTargetName, kind: 'listener' as const, legacyFieldPath: initialFieldPath,
    } : null)
    if (!intent) return
    const fingerprint = JSON.stringify(intent)
    if (appliedInitialTarget.current === fingerprint) return
    appliedInitialTarget.current = fingerprint
    const target = matchNativePresetTarget(workspace.targets, intent)
    const slot = target ? matchNativePresetSlot(target, intent) : undefined
    setPlacement(slot?.field === 'tls.certificate_pair' ? 'merge' : 'replace')
    if (slot?.field === 'tls.certificate_pair') setTlsTargetPointer(slot.pointer)
    setTargetPointer(slot?.pointer ?? (target ? `/${target.index}` : ''))
    setUnavailableField(!slot)
    setManualPointer(false)
    setSelectedId('')
  }, [workspace, initialIntent, initialTargetName, initialFieldPath])
  useEffect(() => { onPendingChange?.(pending || tlsPreparing)
    return () => { onPendingChange?.(false) }
  }, [pending, tlsPreparing, onPendingChange])

  const selectedEntryIndex = /^\/(0|[1-9]\d*)(?:\/|$)/.exec(targetPointer)?.[1] ?? ''
  const selectedTarget = workspace?.targets.find(entry => String(entry.index) === selectedEntryIndex)
  const tlsSlots = (workspace?.targets ?? []).flatMap(target => (target.slots ?? [])
    .filter(slot => slot.field === 'tls.certificate_pair' && slot.target_kind === 'tls')
    .map(slot => ({ pointer: slot.pointer, label: `${target.name} · TLS #${(slot.target_index ?? 0) + 1}` })))
  const tlsTargetSlot = tlsSlots.find(slot => slot.pointer === tlsTargetPointer) ??
    (tlsSlots.length === 1 ? tlsSlots[0] : null)
  const tlsAlreadyBound = !!tlsTargetSlot && !!workspace?.bindings.find(binding =>
    binding.target_pointer === tlsTargetSlot.pointer)
  const availableSlots = (selectedTarget?.slots ?? []).filter(slot =>
    slotSupportsPlacement(slot, placement === 'append' ? 'replace' : placement))
  const matchedSlot = availableSlots.find(slot => slot.pointer === targetPointer.trim())
  const shortcuts = nativePresetTargetShortcuts(selectedTarget, placement)
  const expectedShape = matchedSlot?.shape ?? nativePresetExpectedShape(placement, targetPointer.trim(), shortcuts)
  const compatibleCandidates = (workspace?.candidates ?? []).filter(candidate =>
    (isOverlay ? candidate.overlay_compatible : candidate.compatible) &&
    (candidate.engine !== 'wg' || (isOverlay && matchedSlot?.field.startsWith('wg.'))) &&
    nativePresetShapeCompatible(candidate.value_shape, expectedShape) &&
    (candidate.kind !== 'tls-pair' || (placement === 'merge' && matchedSlot?.field === 'tls.certificate_pair')) &&
    (matchedSlot?.field !== 'tls.certificate_pair' || candidate.kind === 'tls-pair'))
  const boundPointer = workspace?.bindings.find(binding =>
    isOverlay && binding.target_pointer === targetPointer.trim())
  const selected = workspace?.candidates.find(candidate => candidate.id === selectedId)
  const attached = workspace?.bindings.find(binding => binding.block_id === detachId)
  const selectedCompatible = !!selected && !boundPointer && !unavailableField &&
    compatibleCandidates.some(candidate => candidate.id === selected.id)
  const input = (block: PresetCandidate): Extract<BlazePresetBindingChange, { operation: 'preset_binding_attach' }> => ({
    operation: 'preset_binding_attach', block_id: block.id, expected_block_revision: block.revision, pin,
    insertion_mode: placement, ...(isOverlay ? { target_pointer: targetPointer.trim() } : {}),
  })

  async function prepareTlsPair(resource: CoreTlsResource) {
    if (!canPrepareTlsBlock || !tlsTargetSlot || tlsAlreadyBound) return
    setTlsPreparing(true)
    setPreview(null)
    try {
      const block = await $fetch<{ id: string; revision: number }>(
        `/api/composable-presets/tls/${encodeURIComponent(resource.id)}/blazecore-pair`,
        { method: 'POST' },
      )
      await refresh()
      setPlacement('merge')
      setTargetPointer(tlsTargetSlot.pointer)
      setTlsTargetPointer(tlsTargetSlot.pointer)
      setSelectedId(block.id)
      setManualPointer(false)
      setUnavailableField(false)
      setPin(true)
      toast.success(tr('tlsPairReady'))
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409
        ? tr('presetConflict') : tr('tlsPairFailed'))
    } finally { setTlsPreparing(false) }
  }

  async function prepare() {
    if (!selected || !selectedCompatible || !canMutate || !pointerReady || (isOverlay && !manualPointer && !matchedSlot)) return
    setPreviewLoading(true)
    setPreview(null)
    try {
      const result = await onPreviewBinding(input(selected))
      if (result) setPreview(result)
    } finally { setPreviewLoading(false) }
  }

  async function attach() {
    if (!preview || !selected || preview.block_id !== selected.id ||
        preview.core_revision !== revision || preview.block_revision !== selected.revision ||
        preview.insertion_mode !== placement || preview.target_pointer !== (isOverlay ? targetPointer.trim() : null) ||
        !selectedCompatible || !pointerReady || (isOverlay && !manualPointer && !matchedSlot) || !canMutate) return
    setPending(true)
    try {
      if (await onStageBinding(input(selected))) {
        toast.success(tr('draftStaged'))
        setPreview(null)
        setSelectedId('')
      }
    } finally { setPending(false) }
  }

  async function detach() {
    if (!attached || !canMutate) return
    setPending(true)
    try {
      if (await onStageBinding({ operation: 'preset_binding_detach', block_id: attached.block_id })) {
        toast.success(tr('draftStaged'))
        setDetachId(null)
      }
    } finally { setPending(false) }
  }

  return <section className="min-w-0 space-y-4" aria-label={tr('presetPickerTitle')}>
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{tr('presetPickerTitle')}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">{tr('presetPickerDescription')}</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={loading || pending} onClick={() => {
        void refresh()
        void refreshTls()
      }}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tx('reload')}
      </Button>
    </div>
    {loading && !draftWorkspace && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
    {error && !draftWorkspace && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{tr('presetLoadError')}</p>}
    {workspace && workspaceReady && <>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{tr('presetBoundTitle')}</h3>
        {workspace.bindings.length === 0 && <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{tr('presetBoundEmpty')}</p>}
        {workspace.bindings.map(binding => <div key={binding.block_id}
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <span className="break-words font-medium">{binding.name}</span>
              <Badge variant="outline">{binding.engine} / {binding.kind}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {binding.pinned_revision !== null ? tr('presetPinned', { version: binding.pinned_revision }) : tr('presetFloating')}
              {' · '}{tr('presetCurrent', { version: binding.current_revision })}
            </p>
            <p className="break-all font-mono text-xs text-muted-foreground">
              {binding.insertion_mode === 'append' ? tr('presetPlacementAppend') :
                `${binding.insertion_mode} · ${binding.target_pointer}`}
            </p>
            {binding.stale && <p role="alert" className="text-xs text-destructive">{tr('presetStale')}</p>}
          </div>
          {canEdit && <Button type="button" size="sm" variant="outline" disabled={!canMutate}
            onClick={() => setDetachId(binding.block_id)}>{tr('presetDetach')}</Button>}
        </div>)}
      </div>
      <div className="space-y-4 border-t pt-4">
        <h3 className="text-sm font-semibold">{tr('presetAvailable')}</h3>
        <div className="flex flex-wrap gap-2" role="group" aria-label={tr('presetPlacement')}>
          {(['append', 'replace', 'merge', 'concat'] as const).map(mode => <Button key={mode}
            type="button" size="sm" disabled={!canMutate} aria-pressed={placement === mode}
            variant={placement === mode ? 'default' : 'outline'}
            onClick={() => { setPlacement(mode); setUnavailableField(false); setSelectedId(''); setPreview(null) }}>
            {tr(`presetPlacement${mode[0].toUpperCase()}${mode.slice(1)}`)}
          </Button>)}
        </div>
        <div className="grid max-w-4xl gap-3 sm:grid-cols-2">
          <label className="block min-w-0 space-y-2 text-sm"><span>{tr('presetChooseBlock')}</span>
            <Select value={selectedId} disabled={!canMutate || !compatibleCandidates.length}
              onValueChange={value => { setSelectedId(value); setPreview(null) }}>
              <SelectTrigger aria-label={tr('presetChooseBlock')}><SelectValue placeholder={tr('presetChooseBlock')} /></SelectTrigger>
              <SelectContent>{compatibleCandidates.map(candidate => <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.name} · {tr(`presetValueShape_${candidate.value_shape ?? 'unknown'}`)} · v{candidate.revision}
              </SelectItem>)}</SelectContent>
            </Select>
          </label>
          {isOverlay && <label className="block min-w-0 space-y-2 text-sm"><span>{tr('presetPointerEntry')}</span>
            <Select value={selectedEntryIndex} disabled={!canMutate || !workspace.targets.length}
              onValueChange={value => { setTargetPointer(`/${value}`); setUnavailableField(false); setSelectedId(''); setPreview(null) }}>
              <SelectTrigger aria-label={tr('presetPointerEntry')}>
                <SelectValue placeholder={tr('presetPointerChoose')} />
              </SelectTrigger>
              <SelectContent>{workspace.targets.map(target => <SelectItem key={target.index} value={String(target.index)}>
                {target.index} · {target.kind} · {target.name}
              </SelectItem>)}</SelectContent>
            </Select>
          </label>}
        </div>
        {!compatibleCandidates.length && <p role="status" className="text-sm text-muted-foreground">
          {tr('presetNoCompatible')}
        </p>}
        {isOverlay && <div className="max-w-4xl space-y-2 rounded-md border p-3">
          <p className="text-xs text-muted-foreground">{tr('presetFieldHint')}</p>
          {unavailableField && <p role="alert" className="text-xs text-destructive">{tr('presetFieldUnavailable')}</p>}
          {boundPointer && <p role="status" className="text-xs text-muted-foreground">
            {tr('presetFieldBound', { name: boundPointer.name })}
          </p>}
          {!!selectedTarget && <label className="block space-y-2 text-sm">
            <span>{tr('presetChooseField')}</span>
            <Select value={matchedSlot?.pointer ?? ''} disabled={!canMutate || !availableSlots.length}
              onValueChange={pointer => { setTargetPointer(pointer); setUnavailableField(false);
                setManualPointer(false); setSelectedId(''); setPreview(null) }}>
              <SelectTrigger aria-label={tr('presetChooseField')}>
                <SelectValue placeholder={tr('presetChooseField')} />
              </SelectTrigger>
              <SelectContent>{availableSlots.map(slot => <SelectItem key={slot.pointer} value={slot.pointer}>
                {tr(`presetField_${slot.field.replace(/\./g, '_')}`)}
                {slot.path_name !== null ? ` · ${slot.path_name} · ${tr('egressHop', { number: (slot.hop_index ?? 0) + 1 })}` : ''}
                {slot.peer_index !== undefined ? ` · ${tr('wgPeerNumber', { number: slot.peer_index + 1 })}` : ''}
                {slot.target_kind !== undefined ? ` · ${slot.target_kind.toUpperCase()} #${(slot.target_index ?? 0) + 1}` : ''}
                {' · '}{tr(`presetValueShape_${slot.shape}`)}
              </SelectItem>)}</SelectContent>
            </Select>
          </label>}
          <Button type="button" size="sm" variant="ghost" disabled={!canMutate}
            aria-expanded={manualPointer} onClick={() => { setManualPointer(current => !current); setUnavailableField(false) }}>
            {tr('presetManualPointer')}
          </Button>
          {manualPointer && <>
            <p className="text-xs text-muted-foreground">{tr('presetPointerDescription')}</p>
          {!!shortcuts.length && <div className="flex flex-wrap gap-2" role="group" aria-label={tr('presetShortcutTitle')}>
            {shortcuts.map(shortcut => <Button key={shortcut.pointer} type="button" size="sm"
              variant={targetPointer === shortcut.pointer ? 'secondary' : 'outline'} disabled={!canMutate}
              onClick={() => { setTargetPointer(shortcut.pointer); setSelectedId(''); setPreview(null) }}>
              {tr(shortcut.labelKey)}
            </Button>)}
          </div>}
          <label className="block space-y-2 text-sm"><span>{tr('presetPointer')}</span>
            <Input dir="ltr" aria-label={tr('presetPointer')} value={targetPointer} disabled={!canMutate}
              placeholder="/0/protocol/password" onChange={event => { setTargetPointer(event.target.value); setSelectedId(''); setPreview(null) }} />
          </label>
          {!pointerReady && <p role="alert" className="text-xs text-destructive">{tr('presetPointerInvalid')}</p>}
          <p className="text-xs text-muted-foreground">{tr('presetShortcutWarning')}</p>
          </>}
        </div>}
        {selected && <div className="flex max-w-4xl flex-wrap items-center justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0 space-y-1">
            <span className="block break-words text-sm font-medium">{selected.name}</span>
            <p className="text-xs text-muted-foreground">{selected.engine} / {selected.kind} · v{selected.revision}</p>
          </div>
          {selectedCompatible && <label className="flex items-center gap-2 text-sm">
            <span>{tr('presetPin')}</span>
            <Switch checked={pin} disabled={!canMutate}
              onCheckedChange={value => { setPin(value); setPreview(null) }} aria-label={tr('presetPin')} />
          </label>}
          {!selectedCompatible && <p role="alert" className="text-xs text-destructive">
            {tr(`presetReason_${(isOverlay ? selected.overlay_reason : selected.reason) ?? 'unsupported_kind'}`)}
          </p>}
        </div>}
        <p className="text-xs text-muted-foreground">{tr('presetNoSecrets')}</p>
        {canEdit && <Button type="button" size="sm" disabled={!canMutate || !selectedCompatible || !pointerReady || (isOverlay && !manualPointer && !matchedSlot)}
          onClick={() => void prepare()}>
          <ShieldCheck className="me-2 size-4" aria-hidden />
          {previewLoading ? tr('presetPreviewLoading') : tr('presetPreview')}
        </Button>}
      </div>
      {serverStale && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-xs text-destructive">
        {tr('presetConflict')}
      </p>}
      <div className="space-y-3 border-t pt-4">
        <h3 className="text-sm font-semibold">{tr('tlsPairHeading')}</h3>
        <p className="text-xs text-muted-foreground">{tr('tlsPairDescription')}</p>
        {tlsAlreadyBound && <p role="status" className="text-xs text-muted-foreground">
          {tr('tlsPairAlreadyBound')}
        </p>}
        {!canCreateBlock && canEdit && <p className="text-xs text-muted-foreground">
          {tr('tlsPairCreatePermission')}
        </p>}
        {canCreateBlock && documentDirty && canEdit && <p className="text-xs text-muted-foreground">
          {tr('tlsPairUnsavedDraft')}
        </p>}
        {tlsLoading && <p role="status" className="text-xs text-muted-foreground">{t('coreEditor.tlsResources.loading')}</p>}
        {tlsError && <p role="alert" className="text-xs text-destructive">{t('coreEditor.tlsResources.failed')}</p>}
        {!tlsLoading && !tlsError && certificates.length === 0 &&
          <p role="status" className="text-xs text-muted-foreground">{t('coreEditor.tlsResources.empty')}</p>}
        {tlsSlots.length > 0 ? <label className="block max-w-xl space-y-2 text-sm">
          <span>{tr('tlsPairChooseTarget')}</span>
          <Select value={tlsTargetSlot?.pointer ?? ''} disabled={!canMutate}
            onValueChange={setTlsTargetPointer}>
            <SelectTrigger aria-label={tr('tlsPairChooseTarget')}>
              <SelectValue placeholder={tr('tlsPairChooseTarget')} />
            </SelectTrigger>
            <SelectContent>{tlsSlots.map(slot => <SelectItem key={slot.pointer} value={slot.pointer}>
              {slot.label}
            </SelectItem>)}</SelectContent>
          </Select>
        </label> : <p className="text-xs text-muted-foreground">{tr('tlsPairNoTarget')}</p>}
        <CoreTlsResourceList resources={certificates} busy={tlsPreparing} disabled={!canPrepareTlsBlock ||
          !tlsTargetSlot || tlsAlreadyBound || tlsLoading || tlsError}
          actionLabel={tr('tlsPairPrepare')} actionPendingLabel={tr('tlsPairPreparing')}
          expiresLabel={tr('tlsPairExpires')} onAction={cert => { void prepareTlsPair(cert) }} />
        <p className="text-xs text-muted-foreground">{tr('tlsPairImpactHint')}</p>
        <Link to="/tls-presets" className="text-sm text-primary hover:underline">{tx('tlsHeading')}</Link>
      </div>
    </>}
    <Link to="/nodes/presets?section=blocks" className="inline-block text-sm text-primary hover:underline">{tr('presetCatalog')}</Link>
    <AlertDialog open={preview !== null} onOpenChange={open => { if (!open && !pending) setPreview(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('presetAttachConfirm')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('presetAttachExplanation')}</AlertDialogDescription>
      </AlertDialogHeader>
        <div className="space-y-2 rounded-md border p-3 text-sm">
          <p className="font-medium">{preview?.block_name} · v{preview?.block_revision}</p>
          {preview?.insertion_mode === 'append'
            ? <p className="text-xs text-muted-foreground">{tr('presetPreviewCount', { count: preview?.added_entries.length ?? 0 })}</p>
            : <p className="break-all text-xs text-muted-foreground">{preview?.insertion_mode} · {preview?.target_pointer}</p>}
          {preview?.added_entries.map((entry, index) => <div key={`${index}:${entry.name}`}
            className="flex min-w-0 items-center justify-between gap-3 text-xs">
            <span className="min-w-0 break-all">{entry.name}</span><Badge variant="outline">{entry.kind}</Badge>
          </div>)}
          <p className="text-xs text-muted-foreground">{pin ? tr('presetPin') : tr('presetFloating')}</p>
        </div>
        <AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={!canMutate} onClick={event => { event.preventDefault(); void attach() }}>
            {tr('presetAttach')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={detachId !== null} onOpenChange={open => { if (!open && !pending) setDetachId(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('presetDetachConfirm')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('presetDetachExplanation', { name: attached?.name ?? '' })}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!canMutate} onClick={event => { event.preventDefault(); void detach() }}>
          {tr('presetDetach')}
        </AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}
