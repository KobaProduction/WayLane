import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Plus, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { JsonCodeEditorPanel } from '@/features/core-editor/components/shared/json-code-editor-panel'
import { type NativeTemplateType, NATIVE_TEMPLATE_TYPES } from '@/features/nodes/components/native-editor-templates'
import { $fetch } from '@/service/http'
import { getCoreEditorAdapter } from '@/features/core-editor/kit/core-editor-adapters'
import type { NativeRoutingGraph } from './routing-links'
import type { BlazeEntryChange } from '@/features/core-editor/kit/blaze-document-draft'
import { protectedNativeJsonOutline, type NativePresetTarget } from '@/features/core-editor/kit/native-preset-slots'
import { addNativeTemplate, containsUnresolvedTemplate, parsedNativeAdditions, parsedNativeReplacement, nativeReplacementExample, nativeReplacementIdentityMatches, NATIVE_REPLACEMENT_TEMPLATES } from './native-template-append'

const blazeModelAdapter = getCoreEditorAdapter('blazecore')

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

/** Original Node-native templates adapted to the shared document Draft.
 * Append and full replacement require newly supplied data; existing secrets are never hydrated. */
export function BlazeCoreNativeTemplatesSection({
  configId, revision, canEdit, initialTemplate, protectedSnapshot, protectedDraft, draftGraph,
  onProtectedSnapshot, onProtectedDraftChange, disableStaging, onDirtyChange, onStageEntryChange,
}: {
  configId: string
  revision: number
  canEdit: boolean
  initialTemplate?: NativeTemplateType
  protectedSnapshot: { revision: number; text: string } | null
  protectedDraft: string
  draftGraph: NativeRoutingGraph | null
  onProtectedSnapshot: (revision: number, text: string) => void
  onProtectedDraftChange: (value: string) => void
  disableStaging: boolean
  onDirtyChange: (dirty: boolean) => void
  onStageEntryChange: (change: BlazeEntryChange) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const tr = useCallback((key: string, values?: Record<string, string | number>) =>
    t(`coreEditor.blaze.${key}`, values), [t])
  const [mode, setMode] = useState<'append' | 'replace' | 'inspect' | 'edit'>(
    protectedSnapshot && protectedSnapshot.text !== protectedDraft ? 'edit' : 'append')
  const [targetKind, setTargetKind] = useState<'listener' | 'group'>('listener')
  const [targetName, setTargetName] = useState('')
  const [inventory, setInventory] = useState<NativeRoutingGraph | null>(null)
  const [outline, setOutline] = useState<{
    revision: number
    targets: NativePresetTarget[]
    bindings: Array<{ target_pointer: string | null; insertion_mode: string; name: string }>
  } | null>(null)
  const [outlineLoading, setOutlineLoading] = useState(false)
  const [outlineError, setOutlineError] = useState(false)
  const [protectedLoading, setProtectedLoading] = useState(false)
  const [protectedError, setProtectedError] = useState(false)
  const [inventoryError, setInventoryError] = useState(false)
  const [inventoryLoading, setInventoryLoading] = useState(false)
  const [template, setTemplate] = useState<NativeTemplateType>(initialTemplate ?? 'wireguard-server')
  const [draft, setDraft] = useState('[]')
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const currentRevision = useRef(revision)
  const submitted = useRef(false)
  const protectedDirty = mode === 'edit' && protectedSnapshot !== null && protectedDraft !== protectedSnapshot.text
  // Guarded JSON and typed append/replace commands share the parent document Draft.
  const dirty = mode !== 'edit' && mode !== 'inspect' && draft.trim() !== (mode === 'append' ? '[]' : '{}')
  const parsed = useMemo(() => mode === 'inspect' ? null : mode === 'append' ? parsedNativeAdditions(draft) : parsedNativeReplacement(draft), [draft, mode])
  const placeholders = parsed !== null && containsUnresolvedTemplate(parsed)
  const replacementTemplate = NATIVE_REPLACEMENT_TEMPLATES[targetKind].includes(template)
    ? template : NATIVE_REPLACEMENT_TEMPLATES[targetKind][0]
  const validReplacement = mode !== 'replace' || (!Array.isArray(parsed) && nativeReplacementIdentityMatches(parsed, targetKind, targetName))
  const visibleInventory = draftGraph ?? inventory
  const protectedEntries = useMemo(() => {
    try {
      const parsed = blazeModelAdapter.parseDocument(JSON.parse(protectedDraft))
      return parsed.ok ? parsed.model : null
    } catch { return null }
  }, [protectedDraft])
  const canSave = mode !== 'inspect' && mode !== 'edit' && !disableStaging && canEdit && !pending &&
    !!parsed && !placeholders && validReplacement && revision === currentRevision.current &&
    (mode === 'append' || !!targetName && visibleInventory?.revision === revision)

  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  useEffect(() => {
    if (mode !== 'replace') return
    let cancelled = false
    setInventoryError(false)
    setInventory(null)
    setInventoryLoading(true)
    void $fetch<NativeRoutingGraph>(`/api/core-configurations/blazecore/${configId}/routing-links`, { retry: 0 })
      .then(result => { if (!cancelled) setInventory(result) })
      .catch(() => { if (!cancelled) { setInventoryError(true); setInventory(null) } })
      .finally(() => { if (!cancelled) setInventoryLoading(false) })
    return () => { cancelled = true }
  }, [configId, mode, revision])

  useEffect(() => {
    if (mode !== 'inspect') return
    let cancelled = false
    setOutlineLoading(true)
    setOutlineError(false)
    void $fetch<{ revision: number; targets: NativePresetTarget[];
      bindings: Array<{ target_pointer: string | null; insertion_mode: string; name: string }> }>(
      `/api/core-configurations/blazecore/${configId}/preset-bindings`, { retry: 0 },
    ).then(result => { if (!cancelled) setOutline(result) })
      .catch(() => { if (!cancelled) { setOutlineError(true); setOutline(null) } })
      .finally(() => { if (!cancelled) setOutlineLoading(false) })
    return () => { cancelled = true }
  }, [configId, mode, revision])

  const redactedJson = useMemo(() => outline && outline.revision === revision
    ? JSON.stringify(protectedNativeJsonOutline(outline.targets, revision, outline.bindings), null, 2)
    : '{}', [outline, revision])

  useEffect(() => {
    if (mode !== 'edit' || protectedSnapshot?.revision === revision || protectedDirty) return
    let cancelled = false
    setProtectedLoading(true)
    setProtectedError(false)
    void $fetch<{ revision: number; entries: Record<string, unknown>[] }>(
      `/api/core-configurations/blazecore/${configId}/protected-json`, { retry: 0 },
    ).then(result => {
      if (cancelled) return
      const parsed = blazeModelAdapter.parseDocument(result.entries)
      if (!parsed.ok) throw new Error(parsed.issues[0]?.message ?? 'Invalid protected document')
      const text = JSON.stringify(blazeModelAdapter.serializeDocument(parsed.model), null, 2)
      onProtectedSnapshot(result.revision, text)
    }).catch(() => {
      if (!cancelled) setProtectedError(true)
    }).finally(() => { if (!cancelled) setProtectedLoading(false) })
    return () => { cancelled = true }
  }, [configId, mode, revision, protectedDirty, protectedSnapshot?.revision, onProtectedSnapshot])

  useEffect(() => {
    if (!initialTemplate || submitted.current) return
    submitted.current = true
    setTemplate(initialTemplate)
    setDraft(JSON.stringify(addNativeTemplate([], initialTemplate), null, 2))
  }, [initialTemplate])
  useEffect(() => {
    if (revision !== currentRevision.current && !dirty) currentRevision.current = revision
  }, [revision, dirty])

  function insertTemplate() {
    if (pending || disableStaging || !canEdit || mode !== 'append') return
    const values = Array.isArray(parsed) ? parsed : (draft.trim() === '[]' ? [] : null)
    if (!values) { toast.error(tr('nativeInvalidJsonToast')); return }
    const next = addNativeTemplate(values, template)
    if (!next) { toast.error(tr('nativeTooMany')); return }
    setDraft(JSON.stringify(next, null, 2))
  }
  function buildReplacementExample() {
    if (pending || dirty || !targetName || mode !== 'replace') return
    const example = nativeReplacementExample(targetKind, targetName, replacementTemplate)
    if (!example) { toast.error(tr('nativeWrongSample')); return }
    setDraft(JSON.stringify(example, null, 2))
  }

  function discard() {
    if (pending) return
    if (mode === 'edit') onProtectedDraftChange(protectedSnapshot?.text ?? '[]')
    else setDraft(mode === 'append' ? '[]' : '{}')
    currentRevision.current = revision
  }

  function switchMode(next: 'append' | 'replace' | 'inspect' | 'edit') {
    if (pending || dirty || mode === next) return
    setMode(next)
    // A staged guarded JSON snapshot survives changing editor sections.
    setTargetName('')
    setTemplate('wireguard-server')
    setDraft(next === 'append' ? '[]' : '{}')
    currentRevision.current = revision
  }

  const save = useCallback(async () => {
    if (!canSave || !parsed) return
    setConfirm(false)
    setPending(true)
    try {
      const change: BlazeEntryChange | null = mode === 'append' && Array.isArray(parsed)
        ? { operation: 'native_entries_append', entries: parsed as Record<string, unknown>[] }
        : mode === 'replace' && !Array.isArray(parsed) && targetName
          ? { operation: 'native_entry_replace', kind: targetKind, name: targetName,
              entry: parsed as Record<string, unknown> }
          : null
      if (change && await onStageEntryChange(change)) {
        setDraft(mode === 'append' ? '[]' : '{}')
        toast.success(tr('draftStaged'))
      }
    } finally { setPending(false) }
  }, [canSave, parsed, onStageEntryChange, tr, mode, targetKind, targetName])

  return <section className="space-y-4" aria-label="Расширенный нативный редактор BlazeCore">
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{tr('nativeTitle')}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          {tr('nativeDescription')}
        </p>
      </div>
      <Badge variant="outline">{tr('nativeVersion', { revision })}</Badge>
    </div>
    <div className="flex flex-wrap gap-2" role="group" aria-label={tr('nativeModeTitle')}>
      <Button type="button" size="sm" disabled={pending || dirty || disableStaging} aria-pressed={mode === 'append'}
        variant={mode === 'append' ? 'default' : 'outline'} onClick={() => switchMode('append')}>{tr('nativeAppendMode')}</Button>
      <Button type="button" size="sm" disabled={pending || dirty || disableStaging} aria-pressed={mode === 'replace'}
        variant={mode === 'replace' ? 'default' : 'outline'} onClick={() => switchMode('replace')}>{tr('nativeReplaceMode')}</Button>
      <Button type="button" size="sm" disabled={pending || dirty} aria-pressed={mode === 'inspect'}
        variant={mode === 'inspect' ? 'default' : 'outline'} onClick={() => switchMode('inspect')}>{tr('nativeInspectMode')}</Button>
      <Button type="button" size="sm" disabled={pending || dirty} aria-pressed={mode === 'edit'}
        variant={mode === 'edit' ? 'default' : 'outline'} onClick={() => switchMode('edit')}>{tr('nativeProtectedEditMode')}</Button>
    </div>
    {mode === 'append' ? <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select value={template} onValueChange={value => setTemplate(value as NativeTemplateType)} disabled={pending || !canEdit || disableStaging}>
        <SelectTrigger className="w-full sm:w-72" aria-label={t('nodes.blazecore.nativeTemplateChoice')}><SelectValue /></SelectTrigger>
        <SelectContent>
          {NATIVE_TEMPLATE_TYPES.map(option => <SelectItem key={option} value={option}>{labels[option]}</SelectItem>)}
        </SelectContent>
      </Select>
      <Button type="button" size="sm" variant="outline" disabled={!canEdit || pending || disableStaging} onClick={insertTemplate}>
        <Plus className="me-2 size-4" aria-hidden />{t('nodes.blazecore.nativeAddTemplate')}
      </Button>
    </div> : null}
    {mode === 'replace' && <div className="space-y-3 rounded-md border p-3">
      <p className="text-sm text-muted-foreground">{tr('nativeReplaceHint')}</p>
      {inventoryLoading && !draftGraph && <p role="status" className="text-xs text-muted-foreground">{tr('nativeInventoryLoading')}</p>}
      {inventoryError && !draftGraph && <p role="alert" className="text-xs text-destructive">{tr('nativeInventoryError')}</p>}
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
              {(targetKind === 'listener' ? visibleInventory?.inbounds.map(entry => entry.name) : visibleInventory?.groups.map(group => group.name))?.map(name =>
                <SelectItem key={name} value={name}>{name}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>
      </div>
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
    </div>}
    <p className="text-xs text-muted-foreground">
      {mode === 'inspect' ? tr('nativeInspectDescription') :
        mode === 'edit' ? tr('nativeProtectedDescription') :
          mode === 'append' ? tr('nativeHint') : tr('nativeReplaceDescription')}
    </p>
    {mode === 'inspect' && outlineLoading && <p role="status" className="text-sm text-muted-foreground">{tr('nativeInventoryLoading')}</p>}
    {mode === 'inspect' && outlineError && <p role="alert" className="text-sm text-destructive">{tr('nativeInspectError')}</p>}
    {mode === 'inspect' && outline && outline.revision !== revision && <p role="alert" className="text-sm text-destructive">{tr('nativeStale')}</p>}
    {mode === 'edit' && <>
      <p className="text-xs text-muted-foreground">{tr('nativeProtectedTargetsHint')}</p>
      <p className="text-xs text-muted-foreground">{tr('draftStageHint')}</p>
    </>}
    {mode === 'edit' && protectedLoading && <p role="status" className="text-sm text-muted-foreground">{tr('nativeInventoryLoading')}</p>}
    {mode === 'edit' && protectedError && <p role="alert" className="text-sm text-destructive">{tr('nativeProtectedError')}</p>}
    {mode === 'edit' && protectedSnapshot && protectedSnapshot.revision !== revision &&
      <p role="alert" className="text-sm text-destructive">{tr('nativeStale')}</p>}
    <div className="min-w-0 overflow-hidden rounded-md border">
      <JsonCodeEditorPanel value={mode === 'inspect' ? redactedJson : mode === 'edit' ? protectedDraft : draft}
        onChange={value => { if (mode === 'edit') onProtectedDraftChange(value)
          else if (mode !== 'inspect') setDraft(value) }}
        readOnly={mode === 'inspect' || pending || !canEdit || (mode === 'edit' && !protectedSnapshot)}
        className="min-h-72" />
    </div>
    {mode === 'edit' && protectedDirty && !protectedEntries && <p role="alert" className="text-xs text-destructive">{tr('nativeInvalidJson')}</p>}
    {mode !== 'edit' && parsed === null && dirty && <p role="alert" className="text-xs text-destructive">{mode === 'append' ? tr('nativeInvalidJson') : tr('nativeInvalidReplacement')}</p>}
    {placeholders && <p role="alert" className="text-xs text-destructive">{tr('nativePlaceholder')}</p>}
    {!canEdit && <p className="text-xs text-muted-foreground">{tr('nativeNoAccess')}</p>}
    {currentRevision.current !== revision && dirty && <p role="alert" className="text-xs text-destructive">{tr('nativeStale')}</p>}
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
      <div className="flex flex-wrap gap-3 text-sm">
        <Link to={`/nodes/cores/${configId}?tab=presets`} className="text-primary hover:underline">{tr('presetNativeOverlayLink')}</Link>
        <Link to="/nodes/presets?section=blocks" className="text-primary hover:underline">{tr('presetCatalog')}</Link>
      </div>
      {mode !== 'inspect' && <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending || !dirty} onClick={discard}>
          <RotateCcw className="me-2 size-4" aria-hidden />{tr('nativeDiscard')}
        </Button>
        {mode !== 'edit' && <Button type="button" size="sm" disabled={!canSave} onClick={() => setConfirm(true)}>
          {tr('nativeSave')}
        </Button>}
      </div>}
    </div>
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
  </section>
}
