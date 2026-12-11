import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getCoreConfig, getGetCoreConfigQueryKey, getListCoreBindingsQueryKey } from '@/service/api'
import { $fetch } from '@/service/http'
import { queryClient } from '@/utils/query-client'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { coreServerFingerprint } from '@/features/core-editor/kit/core-editor-session'
import { selectCoreEditorHasActualChanges } from '@/features/core-editor/kit/core-editor-change-state'
import { useCoreEditorStore } from '@/features/core-editor/state/core-editor-store'
import { compatibleCorePresetInbounds, findTargetBinding } from '@/features/nodes/components/core-preset-workspace'
import type { CorePresetKind, CorePresetTarget, CorePresetBinding } from '@/features/nodes/components/core-preset-workspace'

type Preset = { id: string; name: string; kind: CorePresetKind; revision: number; data: Record<string, unknown> }
type BindingView = { presets: Preset[]; bindings: CorePresetBinding[]; target: CorePresetTarget | undefined }
const kinds: ReadonlyArray<{ id: CorePresetKind; label: string }> = [
  { id: 'reality', label: 'REALITY' },
  { id: 'vless', label: 'VLESS Encryption' },
  { id: 'routing', label: 'Routing' },
]

/** Reuse the saved preset catalog's target semantics within the original Xray editor. */
export function XrayPresetBindingsSection({ onPendingChange }: {
  onPendingChange?: (pending: boolean) => void
}) {
  const { t } = useTranslation()
  const tx = (key: string) => t(`nodes.presets.workspace.${key}`)
  const { admin } = useAdmin()
  const canUpdate = hasPermission(admin, 'cores', 'update')
  const coreId = useCoreEditorStore(s => s.coreId)
  const draftDirty = useCoreEditorStore(selectCoreEditorHasActualChanges)
  const rawPending = useCoreEditorStore(s => s.monacoDirty || s.rawSectionPending)
  const serverBaseline = useCoreEditorStore(s => s.serverHydratedFingerprint)
  const [kind, setKind] = useState<CorePresetKind>('reality')
  const [presetId, setPresetId] = useState('')
  const [targetTag, setTargetTag] = useState('')
  const [view, setView] = useState<BindingView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const request = useRef(0)

  const load = useCallback(async () => {
    if (coreId == null) { request.current += 1; setView(null); setLoading(false); return }
    const sequence = ++request.current
    setLoading(true)
    setLoadError(false)
    try {
      const [presets, bindings, targets] = await Promise.all([
        $fetch<Preset[]>('/api/core-presets', { retry: 0 }),
        $fetch<CorePresetBinding[]>('/api/core-presets/bindings', { retry: 0 }),
        $fetch<CorePresetTarget[]>('/api/core-presets/targets', { retry: 0 }),
      ])
      if (sequence !== request.current) return
      setView({ presets, bindings: bindings.filter(binding => binding.core_id === coreId),
        target: targets.find(target => target.core_id === coreId) })
    } catch {
      if (sequence !== request.current) return
      setView(null)
      setLoadError(true)
    } finally { if (sequence === request.current) setLoading(false) }
  }, [coreId])

  useEffect(() => {
    void load()
    return () => { request.current += 1; onPendingChange?.(false) }
  }, [load, onPendingChange])

  const compatible = useMemo(() => compatibleCorePresetInbounds(kind, view?.target), [kind, view?.target])
  const presets = useMemo(() => view?.presets.filter(item => item.kind === kind) ?? [], [kind, view])
  const selectedPreset = presets.find(item => item.id === presetId)
  const currentBinding = coreId != null && targetTag ? findTargetBinding(view?.bindings ?? [], kind, coreId, targetTag) : undefined
  const boundPreset = view?.presets.find(item => item.id === currentBinding?.preset_id)
  const mustSaveFirst = draftDirty || rawPending || !serverBaseline
  const canBind = canUpdate && coreId !== null && !!view?.target && !!selectedPreset &&
    compatible.some(item => item.tag === targetTag) && currentBinding?.preset_id !== selectedPreset.id &&
    !mustSaveFirst && !pending && !loading && !loadError

  function selectKind(next: CorePresetKind) {
    setKind(next)
    setPresetId('')
    setTargetTag(next === 'routing' ? '__routing__' : '')
  }

  async function bind() {
    setConfirm(false)
    if (!canBind || coreId === null || !selectedPreset || !serverBaseline ||
      selectCoreEditorHasActualChanges(useCoreEditorStore.getState())) return
    setPending(true)
    onPendingChange?.(true)
    try {
      // Re-read the same persisted Xray document before mutating its managed projection.
      // A stale local edit must never silently discard another administrator's changes.
      const fresh = await getCoreConfig(coreId, { signal: AbortSignal.timeout(15000) })
      if (coreServerFingerprint(fresh) !== useCoreEditorStore.getState().serverHydratedFingerprint ||
          selectCoreEditorHasActualChanges(useCoreEditorStore.getState())) {
        toast.error(t('coreEditor.session.serverChanged'))
        await queryClient.invalidateQueries({ queryKey: getGetCoreConfigQueryKey(coreId) })
        return
      }
      await $fetch('/api/core-presets/bindings', {
        method: 'POST', body: { core_id: coreId, preset_id: selectedPreset.id, inbound_tag: targetTag },
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetCoreConfigQueryKey(coreId) }),
        queryClient.invalidateQueries({ queryKey: getListCoreBindingsQueryKey() }),
      ])
      toast.success(tx('bound'))
      await load()
    } catch (error) {
      const status = (error as { status?: number; response?: { status?: number } })?.status ??
        (error as { response?: { status?: number } })?.response?.status
      toast.error(tx(status === 409 ? 'errorConflict' : status === 422 ? 'errorInvalid' : 'errorGeneral'))
      if (status === 409) await load()
    } finally { setPending(false); onPendingChange?.(false) }
  }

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
    {view && !loading && <>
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
      {canUpdate && <Button type="button" disabled={!canBind} onClick={() => setConfirm(true)}>{tx('bindingButton')}</Button>}
      {!!view.bindings.length && <div className="space-y-2 border-t pt-3">
        <h3 className="text-sm font-semibold">{t('coreEditor.presets.attached')}</h3>
        {view.bindings.map(binding => <div key={binding.id} className="flex flex-wrap justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <span className="break-words">{binding.kind.toUpperCase()} · {binding.inbound_tag === '__routing__' ? tx('routing') : binding.inbound_tag}</span>
          <span className="break-words text-muted-foreground">{view.presets.find(item => item.id === binding.preset_id)?.name ?? binding.preset_id}</span>
        </div>)}
      </div>}
    </>}
    <Link to={`/nodes/presets?kind=${kind}`} className="inline-block text-sm text-primary hover:underline">
      {t('coreEditor.presets.openCatalog')}
    </Link>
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
          <AlertDialogAction disabled={!canBind} onClick={event => { event.preventDefault(); void bind() }}>{tx('bindConfirm')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}
