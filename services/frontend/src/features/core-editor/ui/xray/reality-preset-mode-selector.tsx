import { Button } from '@/shared/ui/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { confirmedRealityBinding, effectiveRealityPresetSelection, type RealityBinding } from '../../lib/reality-preset-binding'
import { selectCoreEditorHasActualChanges } from '../../lib/core-editor-change-state'
import { useCoreEditorStore } from '../../model/core-editor-store'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { $fetch } from '@/shared/api/http'
import { getCoreConfig, getGetCoreConfigQueryKey, getListCoreBindingsQueryKey } from '@/shared/api/generated'
import { coreServerFingerprint } from '../../lib/core-editor-session'
import { queryClient } from '@/shared/lib/query-client'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { generateRealityKeyPair, numericCoreRevision } from '@/entities/core-config'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'

export type RealityKeyMode = 'manual' | 'preset'

type RealityPreset = {
  id: string
  name: string
  kind: string
  revision: number
  data: { publicKey?: string; shortIds?: string[] }
}

interface Props {
  open: boolean
  coreId: number | null
  inboundSaved: boolean
  inboundTag: string
  initialPresetId?: string
  hasUnsavedChanges: boolean
  mode: RealityKeyMode
  onModeChange: (mode: RealityKeyMode) => void
  onApplied: () => void
}

function readableError(error: unknown, translate: (key: string) => string): string {
  const response = error as {
    status?: number
    data?: { detail?: unknown }
    response?: { status?: number; data?: { detail?: unknown } }
  }
  const detail = response?.data?.detail ?? response?.response?.data?.detail
  const status = response?.status ?? response?.response?.status
  if (typeof detail === 'string' && detail.includes('Core is assigned to an autonomous Node')) {
    return translate('assignedError')
  }
  if (status === 409) return translate('conflictError')
  if (status === 422) return translate('invalidKeyError')
  if (status === 403) return translate('permissionError')
  // Don't expose backend exception details to a subscription administrator.
  return translate('genericError')
}

type RealityScope = Pick<Props, 'open' | 'coreId' | 'inboundTag'>

function useRealityLookupState() {
  const [presets, setPresets] = useState<RealityPreset[]>([])
  const [binding, setBinding] = useState<string | null>(null)
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadedScope, setLoadedScope] = useState<string | null>(null)
  const requestCounter = useRef(0)
  return {
    presets, setPresets, binding, setBinding, selected, setSelected, loading, setLoading,
    loadFailed, setLoadFailed, loadedScope, setLoadedScope, requestCounter,
  }
}

type RealityLookupState = ReturnType<typeof useRealityLookupState>

async function fetchRealityScope(coreId: number | null, inboundTag: string) {
  const [available, assigned] = await Promise.all([
    $fetch<RealityPreset[]>('/api/core-presets'),
    $fetch<RealityBinding[]>('/api/core-presets/bindings'),
  ])
  return {
    presets: available.filter(item => item.kind === 'reality'),
    binding: confirmedRealityBinding(assigned, coreId, inboundTag),
  }
}

function resetRealityLookup(state: RealityLookupState) {
  state.setLoadFailed(true)
  state.setBinding(null)
  state.setPresets([])
}

async function refreshRealityLookup({ open, coreId, inboundTag }: RealityScope, state: RealityLookupState) {
  if (!open) return
  const { requestCounter, setLoadedScope, setLoading, setLoadFailed } = state
  const request = ++requestCounter.current
  setLoadedScope(null)
  setLoading(true)
  setLoadFailed(false)
  try {
    const { presets, binding } = await fetchRealityScope(coreId, inboundTag)
    if (request !== requestCounter.current) return
    state.setPresets(presets)
    state.setBinding(binding)
    state.setSelected(binding ?? '')
    setLoadedScope(`${coreId ?? 'new'}:${inboundTag}`)
  } catch {
    if (request === requestCounter.current) resetRealityLookup(state)
  } finally {
    if (request === requestCounter.current) setLoading(false)
  }
}

function useRealityPresetLookup({ open, coreId, inboundTag }: RealityScope) {
  const state = useRealityLookupState()
  const { requestCounter, setLoadedScope } = state
  const latest = useRef(state)
  latest.current = state
  const refresh = useCallback(() => refreshRealityLookup({ open, coreId, inboundTag }, latest.current), [open, coreId, inboundTag])
  useEffect(() => {
    if (open) void refresh()
    else {
      requestCounter.current += 1
      setLoadedScope(null)
    }
  }, [open, refresh, requestCounter, setLoadedScope])
  return { ...state, refresh, scope: `${coreId ?? 'new'}:${inboundTag}` }
}

function useRealityConfirmation({ open, coreId, inboundTag }: RealityScope) {
  const [replacementKey, setReplacementKey] = useState('')
  const [pending, setPending] = useState(false)
  const [confirmation, setConfirmation] = useState<'manual' | 'preset' | null>(null)
  useEffect(() => { setReplacementKey(''); setConfirmation(null) }, [open, coreId, inboundTag])
  return { replacementKey, setReplacementKey, pending, setPending, confirmation, setConfirmation }
}

function realityHasUnsavedChanges(props: Props) {
  return props.hasUnsavedChanges || selectCoreEditorHasActualChanges(useCoreEditorStore.getState())
}

async function refreshRealityQueries(coreId: number) {
  await queryClient.invalidateQueries({ queryKey: getListCoreBindingsQueryKey() })
  await queryClient.invalidateQueries({ queryKey: getGetCoreConfigQueryKey(coreId) })
}

async function applyRealityMode(context: RealityContext, coreId: number, request: () => Promise<void>, success: string) {
  const { tr, setPending, props } = context
  setPending(true)
  try {
    await request()
    await refreshRealityQueries(coreId)
    toast.success(tr(success))
    props.onApplied()
  } catch (error) {
    toast.error(readableError(error, tr))
  } finally { setPending(false) }
}

type RealityContext = ReturnType<typeof useRealityPresetMode>

function requestConfirmation(context: RealityContext, action: RealityKeyMode) {
  if (realityHasUnsavedChanges(context.props)) return toast.error(context.tr('unsaved'))
  context.setConfirmation(action)
}

async function changePreset(context: RealityContext) {
  const { ready, selectedValue, mismatch, props, tr } = context
  const { coreId, inboundTag } = props
  if (!ready || !selectedValue || !coreId || mismatch) return
  if (realityHasUnsavedChanges(props)) { toast.error(tr('unsavedPreset')); return }
  await applyRealityMode(context, coreId, async () => {
    const fresh = await getCoreConfig(coreId, { signal: AbortSignal.timeout(15000) })
    const revision = numericCoreRevision(fresh)
    const current = useCoreEditorStore.getState()
    if (revision === null || coreServerFingerprint(fresh) !== current.serverHydratedFingerprint || realityHasUnsavedChanges(props))
      throw Object.assign(new Error('Core revision changed'), { status: 409 })
    await $fetch('/api/core-presets/bindings', {
      method: 'POST', body: { core_id: coreId, inbound_tag: inboundTag, preset_id: selectedValue, expected_core_revision: revision },
    })
  }, 'boundSuccess')
}

async function switchToManual(context: RealityContext) {
  const { ready, binding, replacementKey, mismatch, props, tr } = context
  const { coreId, inboundTag } = props
  if (!ready || !coreId || !binding || !replacementKey.trim() || mismatch) return
  if (realityHasUnsavedChanges(props)) { toast.error(tr('unsavedKey')); return }
  await applyRealityMode(context, coreId, async () => {
    await $fetch('/api/core-presets/bindings/reality/manual', {
      method: 'POST', body: { core_id: coreId, inbound_tag: inboundTag, private_key: replacementKey.trim() },
    })
    context.setReplacementKey('')
  }, 'manualSuccess')
}

function useRealityPresetMode(props: Props) {
  const { coreId, inboundSaved, initialPresetId } = props
  const { t } = useTranslation()
  const tr = (key: string, options?: Record<string, string | number>) => t(`coreEditor.realityPresetMode.${key}`, options)
  const { admin } = useAdmin()
  const canUpdate = hasPermission(admin, 'cores', 'update')
  const lookup = useRealityPresetLookup(props)
  const confirmationState = useRealityConfirmation(props)
  const { presets, binding, selected, loadedScope, scope, loading, loadFailed } = lookup
  const { pending } = confirmationState
  const currentPreset = useMemo(() => presets.find(item => item.id === binding), [presets, binding])
  // The list may be populated after the select mounts; keep the confirmed binding selected by default.
  const selectedValue = effectiveRealityPresetSelection(selected, binding)
  const selectedPreset = useMemo(() => presets.find(item => item.id === selectedValue), [presets, selectedValue])
  const verified = loadedScope === scope && !loading && !loadFailed
  const ready = verified && canUpdate && coreId !== null && inboundSaved && !pending
  const mismatch = verified && (initialPresetId ?? null) !== binding
  return { ...lookup, ...confirmationState, props, tr, currentPreset, selectedValue, selectedPreset, verified, ready, mismatch, canUpdate }
}

function RealityModeStatus({ model }: { model: RealityContext }) {
  const { tr, verified, loadFailed, mismatch, canUpdate, refresh, props: { mode, coreId, inboundSaved } } = model
  return <>
      {(!verified && !loadFailed) && <p className="text-xs text-muted-foreground">{tr('loading')}</p>}
      {loadFailed && <div className="space-y-2"><p className="text-xs text-destructive">{tr('loadFailed')}</p><Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>{tr('retry')}</Button></div>}
      {mismatch && <p className="text-xs text-destructive">{tr('mismatch')}</p>}
      {mode === 'preset' && (coreId === null || !inboundSaved) && <p className="text-xs text-muted-foreground">{tr('saveFirst')}</p>}
      {mode === 'preset' && !canUpdate && <p className="text-xs text-muted-foreground">{tr('noPermission')}</p>}
  </>
}

function ManualKeyControls({ model }: { model: RealityContext }) {
  const { tr, binding, verified, currentPreset, replacementKey, setReplacementKey, ready, mismatch, props: { mode } } = model
  if (mode !== 'manual' || !binding || !verified) return null
  return (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{tr('boundInfo', { name: currentPreset?.name ?? binding })}</p>
          <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{tr('changeInfoTitle')}</summary>
            <p className="mt-1">{tr('changeInfo')}</p>
          </details>
          <Input type="password" autoComplete="new-password" aria-label={tr('manualKeyLabel')} placeholder={tr('manualKeyPlaceholder')} value={replacementKey} onChange={event => setReplacementKey(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setReplacementKey(generateRealityKeyPair().privateKey)}>{tr('generateKey')}</Button>
            <Button type="button" size="sm" disabled={!ready || !replacementKey.trim() || mismatch} onClick={() => requestConfirmation(model, 'manual')}>{tr('toManual')}</Button>
          </div>
        </div>
  )
}

function PresetKeyControls({ model }: { model: RealityContext }) {
  const { tr, presets, selectedValue, setSelected, selectedPreset, verified, binding, ready, mismatch, refresh, props: { mode } } = model
  if (mode !== 'preset') return null
  return (
        <div className="space-y-2">
          <Select value={selectedValue} onValueChange={setSelected} disabled={!verified}>
            <SelectTrigger aria-label={tr('presetSelect')}><SelectValue placeholder={tr('presetPlaceholder')} /></SelectTrigger>
            <SelectContent>{presets.map(item => <SelectItem key={item.id} value={item.id}>{item.name} · v{item.revision}</SelectItem>)}</SelectContent>
          </Select>
          {selectedPreset && (
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">{tr('publicSummary', { count: (selectedPreset.data.shortIds ?? []).length })}</summary>
              <div className="mt-2 space-y-1">
                <p>{tr('publicKey')}: <code className="break-all">{selectedPreset.data.publicKey ?? '—'}</code></p>
                <p>{tr('shortIds')}: {(selectedPreset.data.shortIds ?? []).join(', ') || '—'}</p>
                <p>{tr('secretNote')}</p>
              </div>
            </details>
          )}
          {presets.length === 0 && verified && <p className="text-xs text-muted-foreground">{tr('empty')}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {selectedValue === binding && binding && verified
              ? <span className="text-xs text-muted-foreground">{tr('alreadyBound')}</span>
              : selectedValue && <Button type="button" disabled={!ready || mismatch} size="sm" onClick={() => requestConfirmation(model, 'preset')}>{binding ? tr('replacePreset') : tr('bindPreset')}</Button>}
            <Button type="button" size="sm" variant="outline" onClick={() => void refresh()}>{tr('refresh')}</Button>
            <Link className="text-xs text-primary underline" to="/nodes/presets?kind=reality" target="_blank" rel="noopener noreferrer">{tr('manage')}</Link>
          </div>

        </div>
  )
}

function ConfirmRealityChange({ model }: { model: RealityContext }) {
  const { confirmation, setConfirmation, tr, ready, mismatch, props: { coreId, inboundTag } } = model
  return (
      <AlertDialog open={confirmation !== null} onOpenChange={value => { if (!value) setConfirmation(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation === 'manual' ? tr('manualConfirmTitle') : tr('presetConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation === 'manual'
                ? tr('manualConfirmText')
                : tr('presetConfirmText', { core: coreId ?? '—', inbound: inboundTag })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr('cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={!ready || mismatch} onClick={() => {
              const action = confirmation
              setConfirmation(null)
              if (action === 'manual') void switchToManual(model)
              if (action === 'preset') void changePreset(model)
            }}>{tr('confirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
  )
}

export function RealityPresetModeSelector(props: Props) {
  const model = useRealityPresetMode(props)
  const { tr } = model
  const { mode, onModeChange } = props
  return (
    <div className="space-y-3 rounded-md border bg-muted/20 p-3 sm:col-span-2" data-testid="reality-preset-mode-selector">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{tr('title')}</p>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{tr('about')}</summary>
          <p className="mt-1 max-w-lg">{tr('aboutDescription')}</p>
        </details>
      </div>
      <Tabs value={mode} onValueChange={value => onModeChange(value === 'preset' ? 'preset' : 'manual')}>
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="manual">{tr('manualTab')}</TabsTrigger>
          <TabsTrigger value="preset">{tr('presetTab')}</TabsTrigger>
        </TabsList>
      </Tabs>
      <RealityModeStatus model={model} />
      <ManualKeyControls model={model} />
      <PresetKeyControls model={model} />
      <ConfirmRealityChange model={model} />
    </div>
  )
}
