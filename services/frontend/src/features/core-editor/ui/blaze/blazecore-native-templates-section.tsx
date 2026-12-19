import { coreConfigurationDocumentUrl } from '@/entities/core-config'

import { Link } from 'react-router'
import { ChevronDown, Plus, RotateCcw } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Button } from '@/shared/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { JsonCodeEditorPanel } from '../shared/json-code-editor-panel'
import { type NativeTemplateType, NATIVE_TEMPLATE_TYPES } from '@/entities/core-config'
import { NATIVE_REPLACEMENT_TEMPLATES } from '../../lib/blaze-native-template-append'
import { useBlazeNativeTemplate, type NativeTemplateEditor, type NativeTemplateEditorProps, type NativeTemplateMode } from '../../model/use-blaze-native-template'

const labels: Record<NativeTemplateType, string> = {
  'reality-server': 'REALITY · inbound',
  'hysteria2-server': 'Hysteria2 · inbound',
  'wireguard-server': 'WireGuard · inbound',
  'amneziawg-server': 'AmneziaWG · inbound',
  'wireguard-client': 'WireGuard · outbound',
  'amneziawg-client': 'AmneziaWG · outbound',
  'round-robin': 'Round-robin · group',
  'selector': 'Selector · group',
  'url-test': 'URL-test · group',
  'multi-hop': 'Multi-hop · chain',
}

type Part = { model: NativeTemplateEditor; props: NativeTemplateEditorProps }
type ModePart = { model: NativeTemplateEditor; canEdit: boolean; disableStaging: boolean }

const modeTitle: Record<Exclude<NativeTemplateMode, 'edit'>, string> = {
  append: 'nativeAppendMode', replace: 'nativeReplaceMode', inspect: 'nativeInspectMode',
}
const modeDescription: Record<NativeTemplateMode, string> = {
  inspect: 'nativeInspectDescription', edit: 'nativeProtectedDescription', append: 'nativeHint', replace: 'nativeReplaceDescription',
}

function NativeModeMenu({ model, canEdit, disableStaging }: ModePart) {
  const { pending, dirty, protectedDirty, mode, switchMode, tr } = model
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={tr('nativeModeTitle')}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={pending || dirty || protectedDirty}>
            {tr('jsonActions')}<ChevronDown className="ms-2 size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {canEdit && <DropdownMenuItem disabled={disableStaging} onSelect={() => switchMode('append')}>{tr('nativeAppendMode')}</DropdownMenuItem>}
          {canEdit && <DropdownMenuItem disabled={disableStaging} onSelect={() => switchMode('replace')}>{tr('nativeReplaceMode')}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => switchMode('inspect')}>{tr('nativeInspectMode')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {mode !== 'edit' && <span className="self-center text-sm font-medium">{tr(modeTitle[mode])}</span>}
      {mode !== 'edit' && <Button type="button" size="sm" disabled={pending || dirty}
        variant="outline" onClick={() => switchMode('edit')}>{tr('nativeJsonBack')}</Button>}
    </div>
  )
}

function NativeAppendControls({ model, canEdit, disableStaging }: ModePart) {
  const { template, setTemplate, pending, insertTemplate, t } = model
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select value={template} onValueChange={value => setTemplate(value as NativeTemplateType)} disabled={pending || !canEdit || disableStaging}>
        <SelectTrigger className="w-full sm:w-72" aria-label={t('nodes.blazecore.nativeTemplateChoice')}><SelectValue /></SelectTrigger>
        <SelectContent>
          {NATIVE_TEMPLATE_TYPES.map(option => <SelectItem key={option} value={option}>{labels[option]}</SelectItem>)}
        </SelectContent>
      </Select>
      <Button type="button" size="sm" variant="outline" disabled={!canEdit || pending || disableStaging} onClick={insertTemplate}>
        <Plus className="me-2 size-4" aria-hidden />{t('nodes.blazecore.nativeAddTemplate')}
      </Button>
    </div>
  )
}

function NativeReplacementTarget({ model, draftGraph }: { model: NativeTemplateEditor; draftGraph: NativeTemplateEditorProps['draftGraph'] }) {
  const { targetKind, setTargetKind, targetName, setTargetName, pending, inventoryLoading, visibleInventory, tr } = model
  const options = targetKind === 'listener' ? visibleInventory?.inbounds : visibleInventory?.groups
  return (
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-2 text-sm"><span>{tr('nativeReplaceKind')}</span>
          <Select value={targetKind} disabled={pending} onValueChange={value => { setTargetKind(value as 'listener' | 'group'); setTargetName('') }}>
            <SelectTrigger aria-label={tr('nativeReplaceKind')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="listener">Inbound listener</SelectItem><SelectItem value="group">Client group</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label className="space-y-2 text-sm"><span>{tr('nativeReplaceTarget')}</span>
          <Select value={targetName} disabled={pending || (!draftGraph && inventoryLoading) || !visibleInventory} onValueChange={setTargetName}>
            <SelectTrigger aria-label={tr('nativeReplaceTarget')}><SelectValue placeholder={tr('nativeChooseTarget')} /></SelectTrigger>
            <SelectContent>
              {options?.map(({ name }) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>
      </div>
  )
}

function NativeReplacementControls({ model, props }: Part) {
  const { draftGraph } = props
  const { tr, inventoryLoading, inventoryError, targetName, pending, dirty, replacementTemplate, setTemplate,
    targetKind, buildReplacementExample, parsed, validReplacement } = model
  return (
    <div className="space-y-3 rounded-md border p-3">
      <p className="text-sm text-muted-foreground">{tr('nativeReplaceHint')}</p>
      {inventoryLoading && !draftGraph && <p role="status" className="text-xs text-muted-foreground">{tr('nativeInventoryLoading')}</p>}
      {inventoryError && !draftGraph && <p role="alert" className="text-xs text-destructive">{tr('nativeInventoryError')}</p>}
      <NativeReplacementTarget model={model} draftGraph={draftGraph} />
      {targetName && <p className="text-xs text-muted-foreground">{tr('nativeReplaceIdentity', { name: targetName })}</p>}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select disabled={pending || dirty} value={replacementTemplate}
          onValueChange={value => setTemplate(value as NativeTemplateType)}>
          <SelectTrigger className="w-full sm:w-72" aria-label={tr('nativeChooseSample')}><SelectValue /></SelectTrigger>
          <SelectContent>
            {NATIVE_REPLACEMENT_TEMPLATES[targetKind].map(option => <SelectItem key={option} value={option}>{labels[option]}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button type="button" size="sm" variant="outline" disabled={!targetName || pending || dirty}
          onClick={buildReplacementExample}>{tr('nativeBuildSample')}</Button>
      </div>
      {parsed && !Array.isArray(parsed) && !validReplacement && <p role="alert" className="text-xs text-destructive">{tr('nativeIdentityMismatch')}</p>}
    </div>
  )
}

function NativeReadStatus({ model, props }: Part) {
  const { mode, outlineLoading, outlineError, outline, protectedLoading, protectedError, tr } = model
  const { revision, protectedSnapshot } = props
  if (mode === 'inspect') return <>
    {outlineLoading && <p role="status" className="text-sm text-muted-foreground">{tr('nativeInventoryLoading')}</p>}
    {outlineError && <p role="alert" className="text-sm text-destructive">{tr('nativeInspectError')}</p>}
    {outline && outline.revision !== revision && <p role="alert" className="text-sm text-destructive">{tr('nativeStale')}</p>}
  </>
  if (mode !== 'edit') return null
  return <>
    {protectedLoading && <p role="status" className="text-sm text-muted-foreground">{tr('nativeInventoryLoading')}</p>}
    {protectedError && <p role="alert" className="text-sm text-destructive">{tr('nativeProtectedError')}</p>}
    {protectedSnapshot && protectedSnapshot.revision !== revision &&
      <p role="alert" className="text-sm text-destructive">{tr('nativeStale')}</p>}
  </>
}

function NativeFileActions({ model, props }: Part) {
  const { protectedSnapshot, revision, configId, canEdit, disableStaging } = props
  const { exportProjection, pending, protectedDirty, fileInput, nativeInput, importProjection, importNative, tr } = model
  if (protectedSnapshot?.revision !== revision) return null
  return (
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => exportProjection()}>{tr('exportProjection')}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => exportProjection(true)}>{tr('portableTemplate')}</Button>
        {canEdit && <>
          {configId === 'new' && <>
            <input ref={nativeInput} type="file" accept=".json,application/json" hidden onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void importNative(file)
            }} />
            <Button type="button" size="sm" variant="outline" disabled={pending || protectedDirty || disableStaging}
              onClick={() => nativeInput.current?.click()}>{tr('nativeImport')}</Button>
          </>}
          <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void importProjection(file)
          }} />
          <Button type="button" size="sm" variant="outline" disabled={protectedDirty}
            onClick={() => fileInput.current?.click()}>{tr('importProjection')}</Button>
        </>}
        <span className="text-xs text-muted-foreground">{tr('fileScope')}</span>
      </div>
  )
}

function NativeJsonField({ model, props }: Part) {
  const { issue, protectedDraft, onProtectedDraftChange, protectedSnapshot, canEdit } = props
  const { mode, redactedJson, draft, pending, goToIssue, codeEditor, setDraft, tr } = model
  const value = mode === 'inspect' ? redactedJson : mode === 'edit' ? protectedDraft : draft
  const update = (value: string) => {
    if (mode === 'edit') onProtectedDraftChange(value)
    else if (mode !== 'inspect') setDraft(value)
  }
  return (
    <div className="min-w-0 overflow-hidden rounded-md border">
      {issue && mode === 'edit' && <Button type="button" variant="ghost" className="h-auto w-full justify-start whitespace-normal break-all p-2 text-start text-destructive"
        onClick={goToIssue}>{tr('checkRejected')} · <code dir="ltr">{issue.pointer}</code></Button>}
      <JsonCodeEditorPanel onMount={instance => { codeEditor.current = instance; goToIssue() }} value={value}
        onChange={update}
        readOnly={mode === 'inspect' || pending || !canEdit || (mode === 'edit' && !protectedSnapshot)}
        className="min-h-72" />
    </div>
  )
}

function NativeEditStatus({ model, props }: Part) {
  const { canEdit, revision } = props
  const { mode, protectedDirty, protectedEntries, parsed, dirty, placeholders, currentRevision, tr } = model
  return <>
    {mode === 'edit' && protectedDirty && !protectedEntries && <p role="alert" className="text-xs text-destructive">{tr('nativeInvalidJson')}</p>}
    {mode !== 'edit' && parsed === null && dirty && <p role="alert" className="text-xs text-destructive">{mode === 'append' ? tr('nativeInvalidJson') : tr('nativeInvalidReplacement')}</p>}
    {placeholders && <p role="alert" className="text-xs text-destructive">{tr('nativePlaceholder')}</p>}
    {!canEdit && <p className="text-xs text-muted-foreground">{tr('nativeNoAccess')}</p>}
    {currentRevision.current !== revision && dirty && <p role="alert" className="text-xs text-destructive">{tr('nativeStale')}</p>}
  </>
}

function NativeActionsFooter({ model, configId }: { model: NativeTemplateEditor; configId: string }) {
  const { mode, tr, pending, dirty, protectedDirty, discard, canSave, setConfirm } = model
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
      <div className="flex flex-wrap gap-3 text-sm">
        <Link to={coreConfigurationDocumentUrl(configId, 'blazecore', 'presets')} className="text-primary hover:underline">{tr('presetNativeOverlayLink')}</Link>
        <Link to="/nodes/presets?section=blocks" className="text-primary hover:underline">{tr('presetCatalog')}</Link>
      </div>
      {mode !== 'inspect' && <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending || (!dirty && !protectedDirty)} onClick={discard}>
          <RotateCcw className="me-2 size-4" aria-hidden />{tr('nativeDiscard')}
        </Button>
        {mode !== 'edit' && <Button type="button" size="sm" disabled={!canSave} onClick={() => setConfirm(true)}>
          {tr('nativeSave')}
        </Button>}
      </div>}
    </div>
  )
}

function NativeStageDialog({ model }: { model: NativeTemplateEditor }) {
  const { confirm, mode, setConfirm, parsed, targetName, pending, t, tr, canSave, save } = model
  return (
    <AlertDialog open={confirm && mode !== 'edit'} onOpenChange={setConfirm}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{mode === 'append' ? tr('nativeConfirmTitle') : tr('nativeReplaceConfirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {mode === 'append' ? tr('nativeConfirmDescription', { count: Array.isArray(parsed) ? parsed.length : 0 }) :
              tr('nativeReplaceConfirmDescription', { name: targetName })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('nodes.presets.blocks.cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={!canSave} onClick={event => {
            event.preventDefault()
            void save()
          }}>{tr('nativeSave')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Append and replacement require supplied data; existing secrets are never hydrated. */
export function BlazeCoreNativeTemplatesSection(props: NativeTemplateEditorProps) {
  const model = useBlazeNativeTemplate(props)
  const { tr, mode } = model
  return <section className="space-y-4" aria-label={tr('nativeTitle')}>
    <NativeModeMenu model={model} canEdit={props.canEdit} disableStaging={props.disableStaging} />
    {mode === 'append' && <NativeAppendControls model={model} canEdit={props.canEdit} disableStaging={props.disableStaging} />}
    {mode === 'replace' && <NativeReplacementControls model={model} props={props} />}
    <p className="text-xs text-muted-foreground">{tr(modeDescription[mode])}</p>
    {mode === 'edit' && <NativeFileActions model={model} props={props} />}
    <NativeReadStatus model={model} props={props} />
    <NativeJsonField model={model} props={props} />
    <NativeEditStatus model={model} props={props} />
    <NativeActionsFooter model={model} configId={props.configId} />
    <NativeStageDialog model={model} />
  </section>
}
