import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  executePresetTask, getBindingStatus, getCatalogSelection, getDraftStatus, usePresetBindingTarget, usePresetBlockedNavigation,
  usePresetBusy, usePresetCatalog, usePresetDiscard, usePresetDraft, usePresetDraftHydration, usePresetLocation, usePresetUsageSection,
  type PresetAccess, type Preset,
} from './xray-preset-workspace-state'
import {
  attachWorkspacePreset, queueWorkspaceCore, removeWorkspacePreset, renameWorkspacePreset, savePresetMaterial,
  workspacePresetNavigation, type WorkspacePresetTask,
} from './xray-preset-workspace-actions'
import { XrayPresetCatalog, XrayPresetDetails, XrayPresetNotices, XrayPresetSafetyDialogs, XrayPresetToolbar } from './xray-preset-workspace-views'
import { XrayPresetEditor } from './xray-preset-material-view'
import { XrayPresetBindings } from './xray-preset-binding-view'

export function CorePresetsPanel(access: PresetAccess) {
  const { canCreate, canUpdate, canDelete, canReadNodes } = access
  const { t } = useTranslation()
  const tx = (key: string) => t('nodes.presets.workspace.' + key)
  const location = usePresetLocation()
  const { kind, tab, selectedId, navigationAllowed } = location
  const catalog = usePresetCatalog()
  const { loading, loadError, load, ready, bindings, cores, presets } = catalog
  const [search, setSearch] = useState('')
  const selection = getCatalogSelection(catalog, location, search)
  const { selected, visiblePresets, filtered, presetBindings, groupedBindings } = selection
  const usageSection = usePresetUsageSection(ready, selectedId, tab)
  const draft = usePresetDraft(kind)
  const { name, fields, setName, setFields } = draft
  const operation = usePresetBusy()
  const { busy, busyRef } = operation
  const status = getDraftStatus(location, draft, selected, ready, busy)
  const { dirty, matchesDraft, materialReady, revisionConflict, missingPreset, canAct, editingPreset } = status
  const target = usePresetBindingTarget(kind, selectedId, cores)
  const bindingStatus = getBindingStatus(kind, selectedId, selected, bindings, target)
  usePresetDraftHydration(ready, busy, location, selected, draft, status)
  const blocker = usePresetBlockedNavigation(dirty, busyRef, navigationAllowed)
  const discard = usePresetDiscard(dirty, busyRef)
  const { confirmDiscardFor, pendingDiscard, setPendingDiscard } = discard
  const navigation = workspacePresetNavigation({ location, draft, selected, resetTarget: target.reset, clearSearch: () => setSearch(''), discard })
  const { chooseKind, startNew, selectPreset, returnToCatalog, cancelEditor, loadCurrent } = navigation

  const execute: WorkspacePresetTask = task => executePresetTask(task, canAct, operation, tx, load)
  const context = { access, location, draft, status, catalog, selection, bindingTarget: target, bindingStatus, execute, tx }
  const saveMaterial = () => savePresetMaterial(context)
  const renamePreset = () => renameWorkspacePreset(context)
  const removePreset = (preset: Preset) => removeWorkspacePreset(preset, context)
  const attach = () => attachWorkspacePreset(context)
  const applyCore = (coreId: number) => queueWorkspaceCore(coreId, context)
  const canManage = canAct && matchesDraft && (selected ? canUpdate : !selectedId && canCreate)

  return (
    <div className="min-w-0 space-y-3" data-testid="xray-presets-workspace">
      <XrayPresetToolbar {...{ kind, tab, busy, loading, canCreate, ready, revisionConflict, tx, load, chooseKind, startNew, confirmDiscardFor }} />
      <p className="text-xs text-muted-foreground">{tx('description')}</p>
      <XrayPresetNotices {...{ loadError, busy, loading, revisionConflict, missingPreset, tab, selectedId, canCreate, canUpdate, tx, load, loadCurrent, returnToCatalog }} />
      {tab !== 'editor' && <XrayPresetCatalog {...{ search, setSearch, ready, loading, visiblePresets, filtered, selectedId, busy, canUpdate,
        bindings, t, tx, confirmDiscardFor, selectPreset }} />}
      {tab !== 'editor' && selected && ready && <XrayPresetDetails {...{ selected, kind, busy, name, setName, canManage, canAct, canUpdate, canDelete, dirty,
        presetBindings, tx, t, renamePreset, removePreset, returnToCatalog, confirmDiscardFor, selectPreset }} />}
      {tab === 'editor' && selected?.reusable_source && <p role="status">{t('nodes.presets.blocks.portableXrayImmutable', {
        defaultValue: 'This Xray preset is pinned to a reusable source. Create a new projection to change its material.',
      })}</p>}
      {tab === 'editor' && !selected?.reusable_source && (!missingPreset || revisionConflict) && (selectedId ? canUpdate : canCreate) && <XrayPresetEditor {...{ kind, selectedId, t, tx, editingPreset,
        materialReady, name, setName, fields, setFields, canManage, busy, cancelEditor, saveMaterial }} />}
      {tab !== 'editor' && selected && ready && <XrayPresetBindings {...{ kind, selected, cores, presets, canUpdate, canReadNodes, canAct, target,
        bindingStatus, groupedBindings, usageSection, tx, t, attach, applyCore }} />}
      <XrayPresetSafetyDialogs {...{ blocker, busyRef, busy, tx, pendingDiscard, setPendingDiscard }} clearDraft={() => draft.clearDraft(kind)} />
    </div>
  )
}
