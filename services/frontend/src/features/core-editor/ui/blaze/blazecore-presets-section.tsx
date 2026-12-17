
import { Link } from 'react-router'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Switch } from '@/shared/ui/switch'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/shared/ui/alert-dialog'
import { CoreTlsResourceList } from '../shared/core-tls-resource-catalog'
import type { Bound, NativePresetWorkspace } from '../../model/blaze-preset-workspace'
import { useBlazePresetEditor, type NativePresetEditor, type NativePresetEditorProps } from '../../model/use-blaze-preset-editor'

export type { NativePresetWorkspace, NativePresetAttachPreview } from '../../model/blaze-preset-workspace'
type Part = { model: NativePresetEditor }
type WorkspacePart = Part & { workspace: NativePresetWorkspace }

function PresetLoadControls({ model, draftWorkspace }: Part & { draftWorkspace: NativePresetWorkspace | null }) {
  const { loading, error, pending, tx, tr, refresh, refreshTls } = model
  return <>
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <Button type="button" size="sm" variant="outline" disabled={loading || pending} onClick={() => {
        void refresh()
        void refreshTls()
      }}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tx('reload')}
      </Button>
    </div>
    {loading && !draftWorkspace && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
    {error && !draftWorkspace && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{tr('presetLoadError')}</p>}
  </>
}

function BoundPresetRow({ model, binding, canEdit }: Part & { binding: Bound; canEdit: boolean }) {
  const { tr, canMutate, setDetachId } = model
  return (
        <div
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
        </div>
  )
}

function BoundPresetList({ model, workspace, canEdit }: WorkspacePart & { canEdit: boolean }) {
  const { tr } = model
  return (
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{tr('presetBoundTitle')}</h3>
        {workspace.bindings.length === 0 && <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{tr('presetBoundEmpty')}</p>}
        {workspace.bindings.map(binding => <BoundPresetRow key={binding.block_id} model={model} binding={binding} canEdit={canEdit} />)}
      </div>
  )
}

function PresetPlacementPicker({ model }: Part) {
  const { tr, canMutate, placement, setPlacement, setUnavailableField, setSelectedId, setPreview } = model
  return (
        <div className="flex flex-wrap gap-2" role="group" aria-label={tr('presetPlacement')}>
          {(['append', 'replace', 'merge', 'concat'] as const).map(mode => <Button key={mode}
            type="button" size="sm" disabled={!canMutate} aria-pressed={placement === mode}
            variant={placement === mode ? 'default' : 'outline'}
            onClick={() => { setPlacement(mode); setUnavailableField(false); setSelectedId(''); setPreview(null) }}>
            {tr(`presetPlacement${mode[0].toUpperCase()}${mode.slice(1)}`)}
          </Button>)}
        </div>
  )
}

function PresetCandidatePicker({ model, workspace }: WorkspacePart) {
  const { tr, selectedId, canMutate, compatibleCandidates, setSelectedId, setPreview,
    isOverlay, selectedEntryIndex, setTargetPointer, setUnavailableField } = model
  return <>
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
              onValueChange={value => { setTargetPointer(workspace.targets.find(entry => String(entry.index) === value)?.pointer ?? '/' + value); setUnavailableField(false); setSelectedId(''); setPreview(null) }}>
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
  </>
}

function PresetSlotPicker({ model }: Part) {
  const { tr, selectedTarget, matchedSlot, canMutate, availableSlots, setTargetPointer,
    setUnavailableField, setManualPointer, setSelectedId, setPreview } = model
  if (!selectedTarget) return null
  return (
          <label className="block space-y-2 text-sm">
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
          </label>
  )
}

function PresetManualPointer({ model }: Part) {
  const { tr, manualPointer, setManualPointer, setUnavailableField, canMutate,
    shortcuts, targetPointer, setTargetPointer, setSelectedId, setPreview, pointerReady } = model
  return <>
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
  </>
}

function PresetOverlayPanel({ model }: Part) {
  const { tr, isOverlay, unavailableField, boundPointer } = model
  if (!isOverlay) return null
  return (
        <div className="max-w-4xl space-y-2 rounded-md border p-3">
          <p className="text-xs text-muted-foreground">{tr('presetFieldHint')}</p>
          {unavailableField && <p role="alert" className="text-xs text-destructive">{tr('presetFieldUnavailable')}</p>}
          {boundPointer && <p role="status" className="text-xs text-muted-foreground">
            {tr('presetFieldBound', { name: boundPointer.name })}
          </p>}
      <PresetSlotPicker model={model} />
      <PresetManualPointer model={model} />
    </div>
  )
}

function SelectedPresetDetails({ model }: Part) {
  const { tr, selected, selectedCompatible, pin, canMutate, setPin, setPreview, isOverlay } = model
  if (!selected) return null
  return (
        <div className="flex max-w-4xl flex-wrap items-center justify-between gap-3 rounded-md border p-3">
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
        </div>
  )
}

function PresetPicker({ model, workspace, canEdit }: WorkspacePart & { canEdit: boolean }) {
  const { tr, canPrepare, prepare, previewLoading } = model
  return (
    <div className="space-y-4 border-t pt-4">
      <h3 className="text-sm font-semibold">{tr('presetAvailable')}</h3>
      <PresetPlacementPicker model={model} />
      <PresetCandidatePicker model={model} workspace={workspace} />
      <PresetOverlayPanel model={model} />
      <SelectedPresetDetails model={model} />
        <p className="text-xs text-muted-foreground">{tr('presetNoSecrets')}</p>
        {canEdit && <Button type="button" size="sm" disabled={!canPrepare}
          onClick={() => void prepare()}>
          <ShieldCheck className="me-2 size-4" aria-hidden />
          {previewLoading ? tr('presetPreviewLoading') : tr('presetPreview')}
        </Button>}
      </div>
  )
}

function TlsPairPicker({ model, props }: Part & { props: NativePresetEditorProps }) {
  const { canCreateBlock, canEdit, documentDirty } = props
  const { tr, tx, t, tlsAlreadyBound, tlsLoading, tlsError, certificates, tlsSlots, tlsTargetSlot,
    canMutate, setTlsTargetPointer, tlsPreparing, canPrepareTlsBlock, prepareTlsPair } = model
  return (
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
  )
}

function AttachPresetDialog({ model }: Part) {
  const { preview, pending, setPreview, tr, t, pin, canMutate, attach } = model
  return (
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
  )
}

function DetachPresetDialog({ model }: Part) {
  const { detachId, pending, setDetachId, tr, t, attached, canMutate, detach } = model
  return (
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
  )
}

/** Binding selector only. Secret-bearing catalog values never enter browser state. */
export function BlazeCorePresetsSection(props: NativePresetEditorProps) {
  const model = useBlazePresetEditor(props)
  const { workspace, workspaceReady, serverStale, tr } = model
  return <section className="min-w-0 space-y-4" aria-label={tr('presetPickerTitle')}>
    <PresetLoadControls model={model} draftWorkspace={props.draftWorkspace} />
    {workspace && workspaceReady && <>
      <BoundPresetList model={model} workspace={workspace} canEdit={props.canEdit} />
      <PresetPicker model={model} workspace={workspace} canEdit={props.canEdit} />
      {serverStale && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-xs text-destructive">
        {tr('presetConflict')}
      </p>}
      <TlsPairPicker model={model} props={props} />
    </>}
    <Link to="/nodes/presets?section=blocks" className="inline-block text-sm text-primary hover:underline">{tr('presetCatalog')}</Link>
    <AttachPresetDialog model={model} />
    <DetachPresetDialog model={model} />
  </section>
}
