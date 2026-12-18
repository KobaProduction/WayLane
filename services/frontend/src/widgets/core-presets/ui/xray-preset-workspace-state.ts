import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useBeforeUnload, useBlocker, useSearchParams, type BlockerFunction } from 'react-router'
import type { useTranslation } from 'react-i18next'
import { $fetch } from '@/shared/api/http'
import { toast } from 'sonner'
import {
  hasNewPresetMaterial, newPresetFields, presetDraftChanged, safeExistingPresetFields, groupPresetBindings, searchPresets,
  findTargetBinding, presetRevisionConflict, compatibleCorePresetInbounds, portableRoutingBlocker, validCorePresetKind, validCorePresetTab,
} from '@/entities/core-preset'
import type { CorePresetKind, CorePresetTab, CorePresetBinding, CorePresetTarget } from '@/entities/core-preset'

export type Preset = { id: string; name: string; kind: CorePresetKind; data: Record<string, unknown>; revision: number
  reusable_source?: { id: string; revision: number } }
export type Binding = CorePresetBinding
export type PresetAccess = { canCreate: boolean; canUpdate: boolean; canDelete: boolean; canReadNodes: boolean }
export type PresetTranslate = ReturnType<typeof useTranslation>['t']
export type WorkspaceTranslate = (key: string) => string
type DraftBaseline = { kind: CorePresetKind; id: string; preset?: Preset }

export const presetEndpoint = '/api/core-presets'
export const displayKind: Record<CorePresetKind, string> = { reality: 'REALITY', vless: 'VLESS Encryption', routing: 'Routing' }

export function requestErrorKey(error: unknown): string {
  const value = error as { status?: number }
  if (value?.status === 409) return 'errorConflict'
  if (value?.status === 422) return 'errorInvalid'
  return 'errorGeneral'
}

type CatalogSetters = {
  setLoading: (next: boolean) => void
  setLoadError: (next: string) => void
  apply: (items: Preset[], targets: CorePresetTarget[], attached: Binding[]) => void
}

async function loadPresetCatalog(sequence: RefObject<number>, { setLoading, setLoadError, apply }: CatalogSetters) {
  const request = ++sequence.current
  setLoading(true)
  try {
    const [items, targets, attached] = await Promise.all([
      $fetch<Preset[]>(presetEndpoint, { retry: 0, timeout: 15000 }),
      $fetch<CorePresetTarget[]>(presetEndpoint + '/targets', { retry: 0, timeout: 15000 }),
      $fetch<Binding[]>(presetEndpoint + '/bindings', { retry: 0, timeout: 15000 }),
    ])
    if (request !== sequence.current) return
    apply(items, targets, attached)
    setLoadError('')
  } catch (error) {
    if (request === sequence.current) setLoadError(requestErrorKey(error))
  } finally {
    if (request === sequence.current) setLoading(false)
  }
}

export function usePresetCatalog() {
  const [presets, setPresets] = useState<Preset[]>([])
  const [cores, setCores] = useState<CorePresetTarget[]>([])
  const [bindings, setBindings] = useState<Binding[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const sequence = useRef(0)
  const load = useCallback(() => loadPresetCatalog(sequence, { setLoading, setLoadError, apply: (items, targets, attached) => {
    setPresets(items)
    setCores(targets)
    setBindings(attached)
  } }), [])
  useEffect(() => { void load() }, [load])

  return { presets, cores, bindings, loading, loadError, load, ready: !loading && !loadError }
}

export type PresetCatalogState = ReturnType<typeof usePresetCatalog>

function setPresetLocation(setParams: ReturnType<typeof useSearchParams>[1], allowed: RefObject<boolean>, next: CorePresetTab, id: string, typ: CorePresetKind) {
  const query = new URLSearchParams()
  query.set('kind', typ)
  if (next !== 'catalog') query.set('tab', next)
  if (id) query.set('preset', id)
  allowed.current = true
  try { setParams(query) } finally { allowed.current = false }
}

export function usePresetLocation() {
  const [params, setParams] = useSearchParams()
  const kind = validCorePresetKind(params.get('kind') ?? params.get('presets'))
  const tab = validCorePresetTab(params.get('tab'))
  const selectedId = params.get('preset') ?? ''
  const navigationAllowed = useRef(false)
  const navigate = (next: CorePresetTab, id = selectedId, typ = kind) => setPresetLocation(setParams, navigationAllowed, next, id, typ)
  return { kind, tab, selectedId, navigationAllowed, navigate }
}

export type PresetLocation = ReturnType<typeof usePresetLocation>

export function usePresetDraft(kind: CorePresetKind) {
  const [name, setName] = useState('')
  const [fields, setFields] = useState<Record<string, string>>(() => newPresetFields(kind))
  const [baseline, setDraftBaseline] = useState<DraftBaseline | null>(null)
  const hydrateDraft = useCallback((typ: CorePresetKind, preset?: Preset) => {
    setDraftBaseline({ kind: typ, id: preset?.id ?? '', preset })
    setName(preset?.name ?? '')
    setFields(preset ? safeExistingPresetFields(typ, preset.data) : newPresetFields(typ))
  }, [])
  const clearDraft = (typ: CorePresetKind) => {
    setDraftBaseline(null)
    setName('')
    setFields(newPresetFields(typ))
  }
  return { name, fields, baseline, setName, setFields, hydrateDraft, clearDraft }
}

export type PresetDraftState = ReturnType<typeof usePresetDraft>

export function getCatalogSelection({ presets, bindings }: PresetCatalogState, { kind, selectedId }: PresetLocation, search: string) {
  const selected = presets.find(item => item.id === selectedId && item.kind === kind)
  const filtered = presets.filter(item => item.kind === kind)
  const visiblePresets = searchPresets(filtered, search)
  const presetBindings = bindings.filter(binding => binding.preset_id === selected?.id)
  const groupedBindings = groupPresetBindings(presetBindings)
  return { selected, filtered, visiblePresets, presetBindings, groupedBindings }
}

export type PresetCatalogSelection = ReturnType<typeof getCatalogSelection>

export function getDraftStatus({ kind, selectedId }: PresetLocation, { name, fields, baseline }: PresetDraftState, selected: Preset | undefined, ready: boolean, busy: boolean) {
  const matchesDraft = baseline?.kind === kind && baseline.id === selectedId
  const dirty = !!baseline && presetDraftChanged(baseline.kind, name, fields, baseline.preset)
  const revisionConflict = !!matchesDraft && presetRevisionConflict(baseline?.preset, selected, dirty)
  const missingPreset = ready && !!selectedId && !selected
  const atCurrentRevision = matchesDraft && selected?.revision === baseline?.preset?.revision
  const canAct = ready && !busy && !revisionConflict && !missingPreset && (!selectedId || atCurrentRevision)
  const materialReady = matchesDraft && Boolean(name.trim() && hasNewPresetMaterial(kind, fields))
  const editingPreset = selected ?? (matchesDraft ? baseline?.preset : undefined)
  return { matchesDraft, dirty, revisionConflict, missingPreset, canAct, materialReady, editingPreset }
}

export type PresetDraftStatus = ReturnType<typeof getDraftStatus>

export function usePresetDraftHydration(ready: boolean, busy: boolean, { kind, selectedId }: PresetLocation, selected: Preset | undefined, draft: PresetDraftState, status: PresetDraftStatus) {
  const { baseline, hydrateDraft } = draft
  const { dirty, matchesDraft } = status
  useEffect(() => {
    if (!ready || busy || (selectedId && !selected)) return
    if (!matchesDraft || (!dirty && selected?.revision !== baseline?.preset?.revision)) {
      hydrateDraft(kind, selected)
    }
  }, [ready, busy, selected, selectedId, kind, dirty, matchesDraft, baseline, hydrateDraft])
}

export function usePresetBindingTarget(kind: CorePresetKind, selectedId: string, cores: CorePresetTarget[]) {
  const [selectedCore, setSelectedCore] = useState('')
  const [selectedInbound, setSelectedInbound] = useState('')
  const reset = () => {
    setSelectedCore('')
    setSelectedInbound('')
  }
  useEffect(() => { reset() }, [kind, selectedId])
  const availableInbounds = useMemo(() => {
    const target = cores.find(core => String(core.core_id) === selectedCore)
    return compatibleCorePresetInbounds(kind, target)
  }, [kind, cores, selectedCore])
  const currentTarget = cores.find(core => String(core.core_id) === selectedCore)
  return { selectedCore, setSelectedCore, selectedInbound, setSelectedInbound, availableInbounds, currentTarget, reset }
}

export type PresetBindingTarget = ReturnType<typeof usePresetBindingTarget>

export function getBindingStatus(kind: CorePresetKind, selectedId: string, selected: Preset | undefined, bindings: Binding[], target: PresetBindingTarget) {
  const { selectedCore, selectedInbound, availableInbounds } = target
  const targetBinding = findTargetBinding(bindings, kind, Number(selectedCore), selectedInbound)
  const replacingBinding = !!targetBinding && targetBinding.preset_id !== selectedId
  const portableBlocker = portableRoutingBlocker(selected, target.currentTarget)
  const bindingValid = !!selected && !portableBlocker && availableInbounds.some(item => item.tag === selectedInbound) && targetBinding?.preset_id !== selected.id
  return { targetBinding, replacingBinding, bindingValid, portableBlocker }
}

export type PresetBindingStatus = ReturnType<typeof getBindingStatus>

export function usePresetUsageSection(ready: boolean, selectedId: string, tab: CorePresetTab) {
  const usageSection = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (ready && selectedId && tab === 'bindings') usageSection.current?.scrollIntoView({ block: 'nearest' })
  }, [ready, selectedId, tab])
  return usageSection
}

export function usePresetBusy() {
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  return { busy, setBusy, busyRef }
}

export type PresetBusyState = ReturnType<typeof usePresetBusy>

export function usePresetBlockedNavigation(dirty: boolean, busyRef: RefObject<boolean>, allowed: RefObject<boolean>) {
  const blocker = useBlocker(useCallback<BlockerFunction>(({ currentLocation, nextLocation }) =>
    !allowed.current && (dirty || busyRef.current) &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search), [dirty]))
  useBeforeUnload(useCallback(event => {
    if (dirty || busyRef.current) {
      event.preventDefault()
      event.returnValue = ''
    }
  }, [dirty]))
  return blocker
}

export function usePresetDiscard(dirty: boolean, busyRef: RefObject<boolean>) {
  const [pendingDiscard, setPendingDiscard] = useState<(() => void) | null>(null)
  const confirmDiscardFor = (change: () => void) => {
    if (busyRef.current) return
    if (dirty) setPendingDiscard(() => change)
    else change()
  }
  return { pendingDiscard, setPendingDiscard, confirmDiscardFor }
}

export type PresetDiscardState = ReturnType<typeof usePresetDiscard>

export async function executePresetTask(task: () => Promise<void>, canAct: boolean, { busyRef, setBusy }: PresetBusyState, tx: WorkspaceTranslate, load: () => Promise<void>) {
  if (!canAct || busyRef.current) return
  busyRef.current = true
  setBusy(true)
  try { await task() } catch (error) {
    toast.error(tx(requestErrorKey(error)))
    if (requestErrorKey(error) === 'errorConflict') await load()
  } finally {
    busyRef.current = false
    setBusy(false)
  }
}
