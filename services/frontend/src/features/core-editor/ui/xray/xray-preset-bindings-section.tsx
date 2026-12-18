import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { getCoreConfig, getGetCoreConfigQueryKey, getListCoreBindingsQueryKey } from '@/shared/api/generated'
import { $fetch } from '@/shared/api/http'
import { queryClient } from '@/shared/lib/query-client'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { coreServerFingerprint } from '../../lib/core-editor-session'
import { selectCoreEditorHasActualChanges } from '../../lib/core-editor-change-state'
import { useCoreEditorStore } from '../../model/core-editor-store'
import { compatibleCorePresetInbounds, findTargetBinding, portableRoutingBlocker } from '@/entities/core-preset'
import { numericCoreRevision } from '@/entities/core-config'
import type { CorePresetKind, CorePresetTarget, CorePresetBinding } from '@/entities/core-preset'

type Preset = { id: string; name: string; kind: CorePresetKind; revision: number; data: Record<string, unknown>; reusable_source?: object }
type BindingView = { presets: Preset[]; bindings: CorePresetBinding[]; target: CorePresetTarget | undefined }
const kinds: ReadonlyArray<{ id: CorePresetKind; label: string }> = [
  { id: 'reality', label: 'REALITY' },
  { id: 'vless', label: 'VLESS Encryption' },
  { id: 'routing', label: 'Routing' },
]

type BindingPending = (pending: boolean) => void
type Text = ReturnType<typeof useTranslation>['t']

function usePresetPermissions() {
  const { admin } = useAdmin()
  const canUpdate = hasPermission(admin, 'cores', 'update')
  const coreId = useCoreEditorStore(s => s.coreId)
  const draftDirty = useCoreEditorStore(selectCoreEditorHasActualChanges)
  const rawPending = useCoreEditorStore(s => s.monacoDirty || s.rawSectionPending)
  const serverBaseline = useCoreEditorStore(s => s.serverHydratedFingerprint)
  return { canUpdate, coreId, serverBaseline, mustSaveFirst: draftDirty || rawPending || !serverBaseline }
}

async function readBindingView(coreId: number): Promise<BindingView> {
  const [presets, bindings, targets] = await Promise.all([
    $fetch<Preset[]>('/api/core-presets', { retry: 0 }),
    $fetch<CorePresetBinding[]>('/api/core-presets/bindings', { retry: 0 }),
    $fetch<CorePresetTarget[]>('/api/core-presets/targets', { retry: 0 }),
  ])
  return {
    presets, bindings: bindings.filter(binding => binding.core_id === coreId),
    target: targets.find(target => target.core_id === coreId),
  }
}

function usePresetQueryState() {
  const [view, setView] = useState<BindingView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const request = useRef(0)
  return { view, setView, loading, setLoading, loadError, setLoadError, request }
}

type QueryState = ReturnType<typeof usePresetQueryState>

async function refreshBindingView(coreId: number | null, state: QueryState) {
  const { request, setView, setLoading, setLoadError } = state
    if (coreId == null) { request.current += 1; setView(null); setLoading(false); return }
    const sequence = ++request.current
    setLoading(true)
    setLoadError(false)
    try {
    const view = await readBindingView(coreId)
    if (sequence === request.current) setView(view)
    } catch {
      if (sequence !== request.current) return
      setView(null)
      setLoadError(true)
    } finally { if (sequence === request.current) setLoading(false) }
}

function useBindingView(coreId: number | null, onPendingChange?: BindingPending) {
  const state = usePresetQueryState()
  const { request, view, loading, loadError } = state
  const latest = useRef(state)
  latest.current = state
  const load = useCallback(() => refreshBindingView(coreId, latest.current), [coreId])
  useEffect(() => {
    void load()
    return () => { request.current += 1; onPendingChange?.(false) }
  }, [load, onPendingChange])
  return { view, loading, loadError, load }
}

function useBindingSelection() {
  const [kind, setKind] = useState<CorePresetKind>('reality')
  const [presetId, setPresetId] = useState('')
  const [targetTag, setTargetTag] = useState('')
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  function selectKind(next: CorePresetKind) {
    setKind(next)
    setPresetId('')
    setTargetTag(next === 'routing' ? '__routing__' : '')
  }
  return { kind, presetId, setPresetId, targetTag, setTargetTag, pending, setPending, confirm, setConfirm, selectKind }
}

type BindingSelection = ReturnType<typeof useBindingSelection>

function useBindingTargets(coreId: number | null, view: BindingView | null, { kind, presetId, targetTag }: BindingSelection) {
  const compatible = useMemo(() => compatibleCorePresetInbounds(kind, view?.target), [kind, view?.target])
  const presets = useMemo(() => view?.presets.filter(item => item.kind === kind) ?? [], [kind, view])
  const selectedPreset = presets.find(item => item.id === presetId)
  const currentBinding = coreId != null && targetTag ? findTargetBinding(view?.bindings ?? [], kind, coreId, targetTag) : undefined
  const boundPreset = view?.presets.find(item => item.id === currentBinding?.preset_id)
  return { compatible, presets, selectedPreset, currentBinding, boundPreset }
}

async function bindingDocumentIsCurrent(coreId: number, t: Text) {
  const fresh = await getCoreConfig(coreId, { signal: AbortSignal.timeout(15000) })
  const latest = useCoreEditorStore.getState()
  if (coreServerFingerprint(fresh) === latest.serverHydratedFingerprint && !selectCoreEditorHasActualChanges(latest)) return numericCoreRevision(fresh)
  toast.error(t('coreEditor.session.serverChanged'))
  await queryClient.invalidateQueries({ queryKey: getGetCoreConfigQueryKey(coreId) })
  return null
}

async function persistPresetBinding(coreId: number, presetId: string, targetTag: string, revision: number) {
  await $fetch('/api/core-presets/bindings', {
    method: 'POST', body: { core_id: coreId, preset_id: presetId, inbound_tag: targetTag, expected_core_revision: revision },
  })
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: getGetCoreConfigQueryKey(coreId) }),
    queryClient.invalidateQueries({ queryKey: getListCoreBindingsQueryKey() }),
  ])
}

type BindContext = ReturnType<typeof useBindingContext>

function bindingErrorStatus(error: unknown) {
  const response = error as { status?: number; response?: { status?: number } } | undefined
  return response?.status ?? response?.response?.status
}

async function issuePresetBinding(context: BindContext, onPendingChange?: BindingPending) {
  const { coreId, selectedPreset, targetTag, load, t, tx, setPending } = context
  if (coreId === null || !selectedPreset) return
  setPending(true)
  onPendingChange?.(true)
  try {
    const revision = await bindingDocumentIsCurrent(coreId, t)
    if (revision === null) return
    await persistPresetBinding(coreId, selectedPreset.id, targetTag, revision)
    toast.success(tx('bound'))
    await load()
  } catch (error) {
    const status = bindingErrorStatus(error)
    toast.error(tx(status === 409 ? 'errorConflict' : status === 422 ? 'errorInvalid' : 'errorGeneral'))
    if (status === 409) await load()
  } finally { setPending(false); onPendingChange?.(false) }
}

function useBindingContext(onPendingChange?: BindingPending) {
  const { t } = useTranslation()
  const tx = (key: string) => t(`nodes.presets.workspace.${key}`)
  const permissions = usePresetPermissions()
  const query = useBindingView(permissions.coreId, onPendingChange)
  const selection = useBindingSelection()
  const targets = useBindingTargets(permissions.coreId, query.view, selection)
  const portableBlocker = portableRoutingBlocker(targets.selectedPreset, query.view?.target)
  const compatibleSelection = !portableBlocker && !!targets.selectedPreset && targets.currentBinding?.preset_id !== targets.selectedPreset.id &&
    targets.compatible.some(item => item.tag === selection.targetTag)
  const canBind = permissions.canUpdate && permissions.coreId !== null && !!query.view?.target && compatibleSelection &&
    !permissions.mustSaveFirst && !selection.pending && !query.loading && !query.loadError
  return { ...permissions, ...query, ...selection, ...targets, canBind, portableBlocker, t, tx }
}

function bindSelected(context: BindContext, onPendingChange?: BindingPending) {
  context.setConfirm(false)
  if (!context.canBind || !context.serverBaseline || selectCoreEditorHasActualChanges(useCoreEditorStore.getState())) return
  return issuePresetBinding(context, onPendingChange)
}

function BindingSelection({ model }: { model: BindContext }) {
  const { view, loading, t, tx, presetId, setPresetId, pending, presets, kind, targetTag, setTargetTag,
    compatible, currentBinding, boundPreset, canUpdate, canBind, portableBlocker, setConfirm } = model
  if (!view || loading) return null
  return <>
      <div className="grid max-w-3xl gap-3 sm:grid-cols-2">
        <label className="space-y-2 text-sm"><span>{t('coreEditor.presets.choosePreset')}</span>
          <Select value={presetId} onValueChange={setPresetId} disabled={pending || !presets.length}>
            <SelectTrigger aria-label={t('coreEditor.presets.choosePreset')}><SelectValue placeholder={t('coreEditor.presets.choosePreset')} /></SelectTrigger>
            <SelectContent>{presets.map(item => <SelectItem key={item.id} value={item.id}>{item.name} · v{item.revision}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <label className="space-y-2 text-sm"><span>{kind === 'routing' ? tx('routing') : tx('inboundLabel')}</span>
          <Select value={targetTag} onValueChange={setTargetTag} disabled={pending || !compatible.length}>
            <SelectTrigger aria-label={kind === 'routing' ? tx('routing') : tx('inboundLabel')}><SelectValue placeholder={tx('chooseInbound')} /></SelectTrigger>
            <SelectContent>{compatible.map(item => <SelectItem key={item.tag} value={item.tag}>{item.tag === '__routing__' ? tx('routing') : item.tag}</SelectItem>)}</SelectContent>
          </Select>
        </label>
      </div>
      {!presets.length && <p role="status" className="text-sm text-muted-foreground">{t('coreEditor.presets.noPresets')}</p>}
      {!compatible.length && <p role="status" className="text-sm text-muted-foreground">{t('coreEditor.presets.noTargets')}</p>}
      {currentBinding && <p className="text-sm text-muted-foreground">{t('coreEditor.presets.currentBinding', { name: boundPreset?.name ?? currentBinding.preset_id })}</p>}
      {portableBlocker && <p role="status" className="text-sm text-muted-foreground">{t(`nodes.presets.blocks.${portableBlocker}`)}</p>}
      {canUpdate && <Button type="button" disabled={!canBind} onClick={() => setConfirm(true)}>{tx('bindingButton')}</Button>}
      {!!view.bindings.length && <div className="space-y-2 border-t pt-3">
        <h3 className="text-sm font-semibold">{t('coreEditor.presets.attached')}</h3>
        {view.bindings.map(binding => <div key={binding.id} className="flex flex-wrap justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <span className="break-words">{binding.kind.toUpperCase()} · {binding.inbound_tag === '__routing__' ? tx('routing') : binding.inbound_tag}</span>
          <span className="break-words text-muted-foreground">{view.presets.find(item => item.id === binding.preset_id)?.name ?? binding.preset_id}</span>
        </div>)}
      </div>}
  </>
}

function ConfirmBinding({ model, onPendingChange }: { model: BindContext; onPendingChange?: BindingPending }) {
  const { confirm, setConfirm, tx, t, selectedPreset, view, targetTag, currentBinding, boundPreset, canBind } = model
  return (
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tx('bindTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('nodes.presets.workspace.bindingTarget', { preset: selectedPreset?.name ?? '', core: view?.target?.core_name ?? '', target: targetTag === '__routing__' ? tx('routing') : targetTag })}
            {' '}{currentBinding && boundPreset ? t('nodes.presets.workspace.replaceBindingDescription', { name: boundPreset.name }) : ''}
            {' '}{tx('bindDescription')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={!canBind} onClick={event => { event.preventDefault(); void bindSelected(model, onPendingChange) }}>{tx('bindConfirm')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Reuse the saved preset catalog's target semantics within the Xray editor. */
export function XrayPresetBindingsSection({ onPendingChange }: { onPendingChange?: BindingPending }) {
  const model = useBindingContext(onPendingChange)
  const { t, tx, loading, pending, load, kind, selectKind, coreId, mustSaveFirst, loadError } = model
  return <section className="space-y-4" aria-label={t('coreEditor.section.presets')} data-testid="xray-editor-preset-bindings">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <p className="max-w-3xl text-sm text-muted-foreground">{tx('bindingHint')}</p>
      <Button type="button" size="sm" variant="outline" disabled={loading || pending} onClick={() => void load()}>{tx('reload')}</Button>
    </div>
    <div className="flex flex-wrap gap-2" role="group" aria-label={tx('kindLabel')}>
      {kinds.map(option => <Button key={option.id} size="sm" type="button"
        variant={kind === option.id ? 'default' : 'outline'} aria-pressed={kind === option.id}
        disabled={pending} onClick={() => selectKind(option.id)}>{option.label}</Button>)}
    </div>
    {coreId === null && <p role="status" className="rounded-md border p-3 text-sm text-muted-foreground">{t('coreEditor.presets.saveFirst')}</p>}
    {mustSaveFirst && coreId !== null && <p role="status" className="rounded-md border p-3 text-sm text-muted-foreground">{t('coreEditor.presets.saveDraft')}</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
    {loadError && <p role="alert" className="text-sm text-destructive">{tx('loadFailed')}</p>}
    <BindingSelection model={model} />
    <Link to={`/nodes/presets?kind=${kind}`} className="inline-block text-sm text-primary hover:underline">
      {t('coreEditor.presets.openCatalog')}
    </Link>
    <ConfirmBinding model={model} onPendingChange={onPendingChange} />
  </section>
}
