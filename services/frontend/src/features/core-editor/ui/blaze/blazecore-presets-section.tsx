
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Switch } from '@/shared/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/shared/ui/alert-dialog'
import { presetSlotLabel, presetSlotModes } from '../../lib/native-preset-slots'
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

function presetLocation(model: NativePresetEditor, pointer?: string | null) {
  const { workspace, tr } = model
  const target = workspace?.targets.find(entry => entry.slots?.some(slot => slot.pointer === pointer))
  const slot = target?.slots?.find(item => item.pointer === pointer)
  if (!target || !slot) return tr('presetFieldUnavailable')
  return [target.name, presetSlotLabel(slot, tr)].join(' · ')
}

function BoundPresetRow({ model, binding, canEdit }: Part & { binding: Bound; canEdit: boolean }) {
  const { tr, canMutate, setDetachId } = model
  return (
        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <span className="break-words font-medium">{binding.name}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              {binding.pinned_revision != null ? tr('presetPinned', { version: binding.pinned_revision }) : tr('presetFloating')}
              {binding.pinned_revision !== binding.current_revision && ' · ' + tr('presetCurrent', { version: binding.current_revision })}
            </p>
            <p className="break-all text-xs text-muted-foreground">
              {binding.insertion_mode === 'append' ? tr('presetPlacementAppend') :
                presetLocation(model, binding.target_pointer)}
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

function PresetTargetPicker({ model, workspace }: WorkspacePart) {
  const { tr, canMutate, isOverlay, selectedEntryIndex, setTargetPointer, setPlacement,
    setUnavailableField, setSelectedId, setPreview } = model
  const choose = (value: string) => {
    const target = workspace.targets.find(entry => String(entry.index) === value)
    setPlacement(target ? 'replace' : 'append')
    setTargetPointer(target ? target.pointer ?? '/' + target.index : '')
    setUnavailableField(false)
    setSelectedId('')
    setPreview(null)
  }
  return <label className="grid min-w-0 gap-2 text-sm">
    <span>{tr('presetPointerEntry')}</span>
    <Select value={isOverlay ? selectedEntryIndex : 'append'} disabled={!canMutate} onValueChange={choose}>
      <SelectTrigger aria-label={tr('presetPointerEntry')}><SelectValue placeholder={tr('presetPointerChoose')} /></SelectTrigger>
      <SelectContent>
        <SelectItem value="append">{tr('presetPlacementAppend')}</SelectItem>
        {workspace.targets.filter(target => target.slots?.length).map(target =>
          <SelectItem key={target.index} value={String(target.index)}>{target.name}</SelectItem>)}
      </SelectContent>
    </Select>
  </label>
}

function PresetSlotPicker({ model }: Part) {
  const { tr, matchedSlot, canMutate, availableSlots, setTargetPointer, setPlacement,
    setUnavailableField, setSelectedId, setPreview } = model
  const choose = (pointer: string) => {
    setPlacement(presetSlotModes(availableSlots.find(slot => slot.pointer === pointer))[0])
    setTargetPointer(pointer)
    setUnavailableField(false)
    setSelectedId('')
    setPreview(null)
  }
  return <label className="grid min-w-0 gap-2 text-sm">
    <span>{tr('presetChooseField')}</span>
    <Select value={matchedSlot?.pointer ?? ''} disabled={!canMutate || !availableSlots.length} onValueChange={choose}>
      <SelectTrigger aria-label={tr('presetChooseField')}><SelectValue placeholder={tr('presetChooseField')} /></SelectTrigger>
      <SelectContent>{availableSlots.map(slot => <SelectItem key={slot.pointer} value={slot.pointer}>
        {presetSlotLabel(slot, tr)}
      </SelectItem>)}</SelectContent>
    </Select>
  </label>
}

function PresetPlacementPicker({ model }: Part) {
  const { tr, canMutate, modes, placement, setPlacement, setSelectedId, setPreview } = model
  if (modes.length < 2) return null
  return <label className="grid min-w-0 gap-2 text-sm">
    <span>{tr('presetPlacement')}</span>
    <Select value={placement} disabled={!canMutate} onValueChange={value => {
      const mode = modes.find(item => item === value)
      if (mode) { setPlacement(mode); setSelectedId(''); setPreview(null) }
    }}>
      <SelectTrigger aria-label={tr('presetPlacement')}><SelectValue /></SelectTrigger>
      <SelectContent>{modes.map(mode => <SelectItem key={mode} value={mode}>
        {tr('presetPlacement' + mode[0].toUpperCase() + mode.slice(1))}
      </SelectItem>)}</SelectContent>
    </Select>
  </label>
}

function PresetCandidatePicker({ model }: Part) {
  const { tr, selectedId, canMutate, compatibleCandidates, setSelectedId, setPreview } = model
  if (!compatibleCandidates.length) return <p role="status" className="self-end py-2 text-sm text-muted-foreground">
    {tr('presetNoCompatible')}
  </p>
  return <label className="grid min-w-0 gap-2 text-sm">
    <span>{tr('presetChooseBlock')}</span>
    <Select value={selectedId} disabled={!canMutate} onValueChange={value => { setSelectedId(value); setPreview(null) }}>
      <SelectTrigger aria-label={tr('presetChooseBlock')}><SelectValue placeholder={tr('presetChooseBlock')} /></SelectTrigger>
      <SelectContent>{compatibleCandidates.map(candidate => <SelectItem key={candidate.id} value={candidate.id}>
        {candidate.name} · v{candidate.revision}
      </SelectItem>)}</SelectContent>
    </Select>
  </label>
}

function SelectedPresetDetails({ model }: Part) {
  const { tr, selected, selectedCompatible, pin, canMutate, setPin, setPreview, isOverlay } = model
  if (!selected) return null
  return (
        <div className="flex max-w-4xl flex-wrap items-center justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0 space-y-1">
            <span className="block break-words text-sm font-medium">{selected.name}</span>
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

function PresetPicker({ model, workspace }: WorkspacePart) {
  const { tr, canPrepare, prepare, previewLoading, isOverlay, matchedSlot, boundPointer, unavailableField } = model
  const canChoose = !isOverlay || (matchedSlot && !boundPointer && !unavailableField)
  return <div className="space-y-4 border-t pt-4">
    <h3 className="text-sm font-semibold">{tr('presetAvailable')}</h3>
    <div className="grid max-w-4xl gap-3 sm:grid-cols-2">
      <PresetTargetPicker model={model} workspace={workspace} />
      {isOverlay && <PresetSlotPicker model={model} />}
      {canChoose && <PresetPlacementPicker model={model} />}
      {canChoose && <PresetCandidatePicker model={model} />}
    </div>
    {unavailableField && <p role="alert" className="text-sm text-destructive">{tr('presetFieldUnavailable')}</p>}
    {boundPointer && <p role="status" className="text-sm text-muted-foreground">
      {tr('presetFieldBound', { name: boundPointer.name })}
    </p>}
    {canChoose && model.selected && <>
      <SelectedPresetDetails model={model} />
      <Button type="button" size="sm" disabled={!canPrepare} onClick={() => void prepare()}>
        <ShieldCheck className="me-2 size-4" aria-hidden />
        {previewLoading ? tr('presetPreviewLoading') : tr('presetPreview')}
      </Button>
    </>}
  </div>
}

function TlsPairPicker({ model, props }: Part & { props: NativePresetEditorProps }) {
  const { canCreateBlock, canEdit, documentDirty } = props
  const { tr, t, tlsAlreadyBound, tlsLoading, tlsError, certificates, tlsSlots, tlsTargetSlot,
    canMutate, setTlsTargetPointer, tlsPreparing, canPrepareTlsBlock, prepareTlsPair } = model
  if (!tlsSlots.length || !canEdit) return null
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
        <label className="block max-w-xl space-y-2 text-sm">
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
        </label>
        <CoreTlsResourceList resources={certificates} busy={tlsPreparing} disabled={!canPrepareTlsBlock ||
          !tlsTargetSlot || tlsAlreadyBound || tlsLoading || tlsError}
          actionLabel={tr('tlsPairPrepare')} actionPendingLabel={tr('tlsPairPreparing')}
          expiresLabel={tr('tlsPairExpires')} onAction={cert => { void prepareTlsPair(cert) }} />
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
            : <p className="break-all text-xs text-muted-foreground">{presetLocation(model, preview?.target_pointer)}</p>}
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
      {props.canEdit && <PresetPicker model={model} workspace={workspace} />}
      {serverStale && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-xs text-destructive">
        {tr('presetConflict')}
      </p>}
      <TlsPairPicker model={model} props={props} />
    </>}
    <AttachPresetDialog model={model} />
    <DetachPresetDialog model={model} />
  </section>
}
