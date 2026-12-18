import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import { hasNewPresetMaterial } from '@/entities/core-preset'
import type { CorePresetKind, CorePresetTab } from '@/entities/core-preset'
import {
  presetEndpoint, type Preset, type PresetAccess, type PresetBindingStatus, type PresetBindingTarget,
  type PresetCatalogSelection, type PresetCatalogState, type PresetDiscardState, type PresetDraftState,
  type PresetDraftStatus, type PresetLocation, type WorkspaceTranslate,
} from './xray-preset-workspace-state'

export type WorkspacePresetTask = (task: () => Promise<void>) => Promise<void>

type TaskContext = {
  access: PresetAccess
  location: PresetLocation
  draft: PresetDraftState
  status: PresetDraftStatus
  catalog: PresetCatalogState
  selection: PresetCatalogSelection
  bindingTarget: PresetBindingTarget
  bindingStatus: PresetBindingStatus
  execute: WorkspacePresetTask
  tx: WorkspaceTranslate
}

export function parsePresetMaterial(kind: CorePresetKind, fields: Record<string, string>): Record<string, unknown> {
  if (kind === 'routing') return { routing: JSON.parse(fields.routing) }
  if (kind === 'vless') return { decryption: fields.decryption.trim(), encryption: fields.encryption.trim() }
  return {
    private_key: fields.private_key.trim(),
    public_key: fields.public_key?.trim() || undefined,
    short_ids: (fields.short_ids || '').split(',').map(value => value.trim()).filter(Boolean),
    mldsa65_seed: fields.mldsa65_seed?.trim() || undefined,
    mldsa65_verify: fields.mldsa65_verify?.trim() || undefined,
  }
}

function persistPresetMaterial(kind: CorePresetKind, draft: PresetDraftState, previous?: Preset) {
  return $fetch<{ id: string; affected_core_ids?: number[] }>(previous ? presetEndpoint + '/' + previous.id : presetEndpoint, {
    method: previous ? 'PUT' : 'POST',
    body: {
      name: draft.name.trim(),
      kind,
      data: parsePresetMaterial(kind, draft.fields),
      ...(previous ? { expected_revision: draft.baseline?.preset?.revision } : {}),
    },
  })
}

function maySavePresetMaterial({ location, status, access, selection, draft }: TaskContext) {
  const { kind, selectedId } = location
  const { selected } = selection
  const { name, fields } = draft
  return status.matchesDraft && (selected ? access.canUpdate && !selected.reusable_source : access.canCreate) &&
    (!selectedId || selected) && name.trim() && hasNewPresetMaterial(kind, fields)
}

export function savePresetMaterial(context: TaskContext) {
  if (!maySavePresetMaterial(context)) return
  const { location: { kind, navigate }, selection: { selected }, draft, catalog: { load }, execute, tx } = context
  void execute(async () => {
    const result = await persistPresetMaterial(kind, draft, selected)
    toast.success(selected ? tx('rotated') : tx('created'))
    // Accepted material is never kept in the UI after the request.
    draft.hydrateDraft(kind)
    await load()
    navigate('details', result.id)
  })
}

export function renameWorkspacePreset({ access, location: { kind }, selection: { selected }, status, draft, catalog: { load }, execute, tx }: TaskContext) {
  const name = draft.name.trim()
  if (!access.canUpdate || !status.matchesDraft || !selected || !name || name === selected.name) return
  void execute(async () => {
    await $fetch(presetEndpoint + '/' + selected.id + '/name', {
      method: 'PATCH', body: { name, expected_revision: draft.baseline?.preset?.revision },
    })
    toast.success(tx('renamed'))
    draft.hydrateDraft(kind)
    await load()
  })
}

export function removeWorkspacePreset(preset: Preset, { access, status, catalog, draft, location, execute, tx }: TaskContext) {
  if (!access.canDelete || status.dirty || catalog.bindings.some(binding => binding.preset_id === preset.id)) return
  void execute(async () => {
    await $fetch(presetEndpoint + '/' + preset.id, { method: 'DELETE' })
    toast.success(tx('deleted'))
    draft.hydrateDraft(location.kind)
    location.navigate('catalog', '')
    await catalog.load()
  })
}

export function attachWorkspacePreset({ access, selection: { selected }, bindingTarget, bindingStatus, catalog, execute, tx }: TaskContext) {
  const { selectedCore, selectedInbound } = bindingTarget
  if (!access.canUpdate || !selected || !bindingStatus.bindingValid || !selectedCore || !selectedInbound) return
  const revision = catalog.cores.find(core => String(core.core_id) === selectedCore)?.revision
  if (selected.reusable_source && !revision) return void toast.error(tx('loadCurrent'))
  void execute(async () => {
    await $fetch(presetEndpoint + '/bindings', {
      method: 'POST',
      body: { preset_id: selected.id, core_id: Number(selectedCore), inbound_tag: selectedInbound, expected_core_revision: revision },
    })
    toast.success(tx('bound'))
    await catalog.load()
  })
}

export function queueWorkspaceCore(coreId: number, { access, selection: { groupedBindings }, execute, tx }: TaskContext) {
  if (!access.canUpdate || !groupedBindings.some(group => group.coreId === coreId)) return
  void execute(async () => {
    const result = await $fetch<{ queued_nodes: number; status: string }>('/api/core/' + coreId + '/apply', { method: 'POST' })
    if (result.queued_nodes > 0) toast.success(`${tx('queuedSuccess')}: ${result.queued_nodes}. ${tx('queuedVerify')}`)
    else toast.info(tx('queuedNone'))
  })
}

type PresetNavigationActions = {
  location: PresetLocation
  draft: PresetDraftState
  selected?: Preset
  resetTarget: () => void
  clearSearch: () => void
  discard: PresetDiscardState
}

function navigateFromDraft(next: CorePresetTab, typ: CorePresetKind, ctx: PresetNavigationActions, preset?: Preset) {
  ctx.draft.hydrateDraft(typ, preset)
  ctx.resetTarget()
  ctx.location.navigate(next, preset?.id ?? '', typ)
}

function choosePresetKind(next: CorePresetKind, ctx: PresetNavigationActions) {
  ctx.draft.hydrateDraft(next)
  ctx.clearSearch()
  ctx.resetTarget()
  ctx.location.navigate('catalog', '', next)
}

function queueReturnToCatalog(ctx: PresetNavigationActions) {
  ctx.discard.confirmDiscardFor(() => navigateFromDraft('catalog', ctx.location.kind, ctx))
}

function queueCancelPresetEditor(ctx: PresetNavigationActions) {
  const { selected, location, draft, discard } = ctx
  discard.confirmDiscardFor(() => {
    draft.hydrateDraft(location.kind, selected)
    location.navigate(selected ? 'details' : 'catalog', selected?.id ?? '')
  })
}

export function workspacePresetNavigation(ctx: PresetNavigationActions) {
  const { selected, location, draft, discard } = ctx
  return {
    chooseKind: (next: CorePresetKind) => choosePresetKind(next, ctx),
    startNew: () => navigateFromDraft('editor', location.kind, ctx),
    selectPreset: (preset: Preset, next: CorePresetTab = 'details') => navigateFromDraft(next, preset.kind, ctx, preset),
    returnToCatalog: () => queueReturnToCatalog(ctx),
    cancelEditor: () => queueCancelPresetEditor(ctx),
    loadCurrent: () => discard.confirmDiscardFor(() => {
      if (selected) draft.hydrateDraft(location.kind, selected)
      else { draft.hydrateDraft(location.kind); location.navigate('catalog', '') }
    }),
  }
}
