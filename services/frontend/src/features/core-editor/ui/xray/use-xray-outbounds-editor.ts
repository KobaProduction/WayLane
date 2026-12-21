
import { arrayMove } from '@dnd-kit/sortable'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { generateXrayOutboundFromUri, getOutboundFieldVisibility, getOutboundFormCapabilities, type Outbound } from '@waylane/xray-config-kit'
import { useCoreEditorStore } from '../../model/core-editor-store'
import { useXrayPersistModifyGuard } from '../../model/use-xray-persist-modify-guard'
import { profileDuplicateTagMessage, profileTagHasDuplicateUsage } from '../../lib/profile-tag-uniqueness'
import { remapIndexAfterArrayMove } from '../../lib/remap-index-after-move'
import { outboundStreamTransportName } from '../../lib/outbound-stream-dynamic'
import { outboundStreamAccordionBlockingIssues, streamFieldIssuesForOutbound, streamIssueSetKey } from '../../lib/stream-form-fields'
import {
  flattenOutboundSettings, normalizeOutboundShareUriForImport, normalizeSettingsFromEditor,
  stripEmptyStreamSettingsFromRecord, stripSparseOutboundEnvelope,
} from '../../lib/outbound-editor-json'
import { guardStreamFormsCommit } from './stream-form-validity'
import { newOutbound, type OutboundProtocolOption } from '../../lib/numeric-endpoints'
import { K_TAG, OUTBOUND_NO_GENERIC_STREAM_UI, buildOutboundDetailFormValues, cloneOutbound,
  getOutboundStreamSettingsRecord, orderedSettingKeys, sanitizeOutboundForState, switchOutboundProtocol } from './outbound-section-values'
import { collectOutboundRequiredIssues, applyOutboundValidationIssuesToForm } from './outbound-required-fields'
import { removalBlockers, renameBlockers } from '../../lib/xray-outbound-references'
import { replaceOutbound, removeOutbounds, updateOutbounds } from './outbound-profile-list'

type DialogMode = 'add' | 'edit'
type LatencyTestScope = { mode: 'single'; outboundTag: string } | { mode: 'all' }

function useOutboundNavigation() {
  const [uriDraft, setUriDraft] = useState('')
  const [latencyTestScope, setLatencyTestScope] = useState<LatencyTestScope | null>(null)
  return { uriDraft, setUriDraft, latencyTestScope, setLatencyTestScope }
}

function useOutboundPanelState() {
  const [selected, setSelected] = useState(0)
  const [detailOpen, setDetailOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<DialogMode>('edit')
  const [draftOutbound, setDraftOutbound] = useState<Outbound | null>(null)
  const [editOriginalOutbound, setEditOriginalOutbound] = useState<Outbound | null>(null)
  const [blockAddWhileDraftOpen, setBlockAddWhileDraftOpen] = useState(false)
  const navigation = useOutboundNavigation()
  /** Bumps when outbound settings shape changes without row identity changing (edit: protocol switch, URI import). */
  const [settingsFormSeed, setSettingsFormSeed] = useState(0)
  const form = useForm<Record<string, string>>({})
  const initialDraftRef = useRef<Outbound | null>(null)
  return {
    selected, setSelected, detailOpen, setDetailOpen, dialogMode, setDialogMode, draftOutbound, setDraftOutbound,
    editOriginalOutbound, setEditOriginalOutbound, blockAddWhileDraftOpen, setBlockAddWhileDraftOpen,
    ...navigation, settingsFormSeed, setSettingsFormSeed, initialDraftRef, form,
  }
}

function useUnparsedStreamFields() {
  /** Inputs of the MASQUE / XDrive boxes holding text that does not parse, per box; kept outside the form so its resets never clear it. */
  const [invalidStreamInputs, setInvalidStreamInputs] = useState<Record<string, readonly string[]>>({})
  const reportInvalidStreamInputs = useCallback(
    (source: 'masque' | 'xdrive', fields: readonly string[]) => setInvalidStreamInputs(prev => ((prev[source] ?? []).join('|') === fields.join('|') ? prev : { ...prev, [source]: fields })),
    [],
  )
  const hasInvalidStreamInputs = Object.values(invalidStreamInputs).some(list => list.length > 0)
  return { reportInvalidStreamInputs, hasInvalidStreamInputs, resetInvalidInputs: () => setInvalidStreamInputs({}) }
}

type PanelState = ReturnType<typeof useOutboundPanelState>
type StreamFields = ReturnType<typeof useUnparsedStreamFields>
type Catalog = ReturnType<typeof useOutboundCatalog>
type Detail = ReturnType<typeof useOutboundDetail>

function useOutboundCatalog() {
  const profile = useCoreEditorStore(store => store.xrayProfile)
  const coreId = useCoreEditorStore(store => store.coreId)
  const updateXrayProfile = useCoreEditorStore(store => store.updateXrayProfile)
  const outbounds = profile?.outbounds ?? []
  return { profile, coreId, updateXrayProfile, outbounds, hasOutbounds: outbounds.length > 0 }
}

function outboundVisibility(ob: Outbound | undefined, visibility: ReturnType<typeof getOutboundFieldVisibility> | null) {
  const managed = !!ob && ob.protocol !== 'unmanaged'
  const genericStream = managed && !OUTBOUND_NO_GENERIC_STREAM_UI.has(ob.protocol)
  const streamVisible = managed && !!visibility?.streamSettings
  const showOutboundStreamSettingsAccordion = streamVisible && genericStream
  const showStandaloneOutboundSockoptAccordion = streamVisible && !genericStream
  const showOutboundFinalmaskAccordion = streamVisible
  const showOutboundStackedAccordions = managed && (streamVisible || 'mux' in ob)
  return { showOutboundStreamSettingsAccordion, showStandaloneOutboundSockoptAccordion, showOutboundFinalmaskAccordion, showOutboundStackedAccordions }
}

function useOutboundDetail(catalog: Catalog, state: PanelState) {
  const { profile, outbounds } = catalog
  const ob = profile ? state.draftOutbound ?? outbounds[state.selected] : undefined
  const outboundCaps = useMemo(() => getOutboundFormCapabilities(), [])
  const visibility = useMemo(() => ob ? getOutboundFieldVisibility(ob, outboundCaps) : null, [ob, outboundCaps])
  const sections = outboundVisibility(ob, visibility)
  const settingsOrder = useMemo(() => orderedSettingKeys(ob, outboundCaps), [ob, outboundCaps])
  const obStreamSettings = useMemo(() => ob ? getOutboundStreamSettingsRecord(ob) : null, [ob])
  const outboundStreamIssues = useMemo(() => ob ? streamFieldIssuesForOutbound(ob) : [], [ob])
  const key = useMemo(() => {
    if (!ob || !sections.showOutboundStreamSettingsAccordion) return ''
    return streamIssueSetKey(outboundStreamAccordionBlockingIssues(outboundStreamIssues, ob.protocol, outboundStreamTransportName(obStreamSettings)))
  }, [ob, sections.showOutboundStreamSettingsAccordion, outboundStreamIssues, obStreamSettings])
  return { ...sections, ob, outboundCaps, visibility, settingsOrder, obStreamSettings, outboundStreamIssues, streamAccordionBlockingKey: key }
}

function useOutboundDefaults(catalog: Catalog, state: PanelState, detail: Detail) {
  const latest = useRef({ profile: catalog.profile, caps: detail.outboundCaps })
  latest.current = { profile: catalog.profile, caps: detail.outboundCaps }
  const { detailOpen, selected, dialogMode, draftOutbound, settingsFormSeed, form } = state
  useEffect(() => {
    const { profile, caps } = latest.current
    if (!detailOpen || !profile) return
    const row = draftOutbound ?? profile.outbounds?.[selected]
    if (row && row.protocol !== 'unmanaged') form.reset(buildOutboundDetailFormValues(row, caps))
  }, [detailOpen, selected, dialogMode, draftOutbound, settingsFormSeed, form])
}

function shouldFinishDraft(state: PanelState) {
  if (state.detailOpen && state.dialogMode === 'add' && state.draftOutbound !== null) {
    state.setBlockAddWhileDraftOpen(true)
    return true
  }
  return false
}

function beginAddOutbound(catalog: Catalog, state: PanelState, protocol: OutboundProtocolOption) {
  if (!catalog.profile || shouldFinishDraft(state)) return
  const created = newOutbound(protocol)
  state.initialDraftRef.current = created
  state.setDraftOutbound(created)
  state.setDialogMode('add')
  state.setUriDraft('')
  state.setDetailOpen(true)
}

function beginEditOutbound(catalog: Catalog, state: PanelState, index: number) {
  if (shouldFinishDraft(state)) return
  const cloned = cloneOutbound(catalog.outbounds[index])
  state.setDraftOutbound(cloned)
  state.setDialogMode('edit')
  state.setEditOriginalOutbound(cloneOutbound(cloned))
  state.setSelected(index)
  state.setUriDraft('')
  state.setDetailOpen(true)
}

function closeOutboundDetail(state: PanelState, invalid: StreamFields) {
  state.setUriDraft('')
  state.setDetailOpen(false)
  state.setDialogMode('edit')
  state.setDraftOutbound(null)
  state.setEditOriginalOutbound(null)
  invalid.resetInvalidInputs()
}

function changeDetailOpen(state: PanelState, invalid: StreamFields, open: boolean) {
  if (!open) return closeOutboundDetail(state, invalid)
  state.setUriDraft('')
  state.setDetailOpen(true)
}

interface OutboundContext {
  state: PanelState
  catalog: Catalog
  detail: Detail
  invalid: StreamFields
  t: ReturnType<typeof useTranslation>['t']
}

function patchOutbound({ state, catalog }: OutboundContext, next: Outbound) {
  const sanitized = sanitizeOutboundForState(next)
  if (state.draftOutbound !== null) state.setDraftOutbound(sanitized)
  else catalog.updateXrayProfile(profile => replaceOutbound(profile, state.selected, sanitized))
}

function isTagDuplicate({ state, catalog }: OutboundContext, candidate: string) {
  return !!catalog.profile && profileTagHasDuplicateUsage(catalog.profile, candidate,
    state.dialogMode === 'edit' ? { owner: 'outbound', index: state.selected } : undefined)
}

function setDuplicateTagError({ state, t }: OutboundContext, candidate: string) {
  state.form.setError(K_TAG, { type: 'validate', message: profileDuplicateTagMessage(t, candidate) })
}

function refreshOutboundSettings({ state, detail }: OutboundContext, row: Outbound) {
  state.setSettingsFormSeed(seed => seed + 1)
  state.form.reset(buildOutboundDetailFormValues(row, detail.outboundCaps))
}

function applyProtocol(context: OutboundContext, value: string) {
  if (!context.detail.ob) return
  const created = switchOutboundProtocol(context.detail.ob, value)
  patchOutbound(context, created)
  refreshOutboundSettings(context, created)
}

function normalizedUriOutbound(ob: Outbound, uri: string) {
  const imported = generateXrayOutboundFromUri(normalizeOutboundShareUriForImport(uri)) as Outbound
  const merged = { ...(ob as object), ...(imported as object) } as Outbound
  return stripSparseOutboundEnvelope({
    ...merged, settings: normalizeSettingsFromEditor(merged.protocol, flattenOutboundSettings(merged)),
  } as Record<string, unknown>) as Outbound
}

function importOutboundUri(context: OutboundContext) {
  const { state, detail: { ob }, t } = context
  const raw = state.uriDraft.trim()
  if (!raw || !ob || ob.protocol === 'unmanaged') return
  try {
    const normalized = normalizedUriOutbound(ob, raw)
    patchOutbound(context, normalized)
    refreshOutboundSettings(context, normalized)
    state.setUriDraft('')
    toast.success(t('success', { defaultValue: 'Success' }))
  } catch (error) {
    toast.error(t('coreEditor.outbound.uriImportFailed', { defaultValue: 'Could not parse that share link.' }), {
      description: error instanceof Error ? error.message : undefined,
    })
  }
}

function normalizeOutboundCommit(row: Outbound, tag: string) {
  return stripEmptyStreamSettingsFromRecord({
    ...row, tag, settings: normalizeSettingsFromEditor(row.protocol, flattenOutboundSettings(row)),
  } as Record<string, unknown>) as Outbound
}

function validateOutboundCommit(context: OutboundContext, row: Outbound) {
  const { t, state, invalid } = context
  const issues = collectOutboundRequiredIssues(row, t)
  if (issues.length > 0) {
    applyOutboundValidationIssuesToForm(issues, state.form, t)
    return false
  }
  if (!guardStreamFormsCommit(t, invalid.hasInvalidStreamInputs, () => streamFieldIssuesForOutbound(row))) return false
  const tag = String(row.tag ?? '').trim()
  if (state.dialogMode === 'edit' && context.catalog.profile) {
    const blocked = renameBlockers(context.catalog.profile, state.selected, tag)
    if (blocked.length) {
      state.form.setError(K_TAG, { type: 'validate', message: t('coreEditor.blaze.unlinkFirst') + ' · ' + blocked.join(', ') })
      return false
    }
  }
  if (!isTagDuplicate(context, tag)) return true
  setDuplicateTagError(context, tag)
  return false
}

function commitOutbound(context: OutboundContext, assertAllowed: () => boolean) {
  const { state, catalog, invalid } = context
  const { draftOutbound, dialogMode, form, selected } = state
  if (!draftOutbound || draftOutbound.protocol === 'unmanaged') return
  const adding = dialogMode === 'add'
  if (adding && !assertAllowed()) return
  const normalized = normalizeOutboundCommit(draftOutbound, (form.getValues(K_TAG) ?? '').trim())
  if (!validateOutboundCommit(context, normalized)) return
  catalog.updateXrayProfile(profile => adding
    ? updateOutbounds(profile, current => [...current, normalized])
    : replaceOutbound(profile, selected, normalized))
  if (adding) state.setSelected(catalog.outbounds.length)
  closeOutboundDetail(state, invalid)
}

function outboundRemovalActions({ state, catalog, t }: OutboundContext) {
  const blockers = (index: number, selected: ReadonlySet<number>) =>
    catalog.profile ? removalBlockers(catalog.profile, index, selected) : []
  function removeMany(indices: number[]) {
    catalog.updateXrayProfile(profile => removeOutbounds(profile, indices))
    state.setSelected(0)
  }
  return {
    blockers, removeMany,
    removeAt: (index: number) => {
      const reasons = blockers(index, new Set([index]))
      if (reasons.length) return toast.error(t('coreEditor.blaze.unlinkFirst'), { description: reasons.join(' · ') })
      removeMany([index])
    },
  }
}

function outboundTableActions(context: OutboundContext) {
  const { state, catalog } = context
  return {
    ...outboundRemovalActions(context),
    beginEdit: (index: number) => beginEditOutbound(catalog, state, index),
    reorder: (from: number, to: number) => {
      catalog.updateXrayProfile(profile => ({ ...profile, outbounds: arrayMove(profile.outbounds ?? [], from, to) }))
      state.setSelected(selected => remapIndexAfterArrayMove(selected, from, to))
    },
  }
}

function useOutboundActions(context: OutboundContext) {
  const { assertNoPersistBlockingErrors } = useXrayPersistModifyGuard()
  const { state, invalid } = context
  return {
    ...outboundTableActions(context), patchOutbound: (next: Outbound) => patchOutbound(context, next),
    isTagDuplicate: (candidate: string) => isTagDuplicate(context, candidate),
    setDuplicateTagError: (candidate: string) => setDuplicateTagError(context, candidate),
    changeProtocol: (value: string) => applyProtocol(context, value),
    handleDetailOpenChange: (open: boolean) => changeDetailOpen(state, invalid, open),
    handleUriImport: () => importOutboundUri(context),
    commitOutbound: () => commitOutbound(context, assertNoPersistBlockingErrors),
  }
}

export function useXrayOutboundsEditor() {
  const { t } = useTranslation()
  const state = useOutboundPanelState()
  const invalid = useUnparsedStreamFields()
  const catalog = useOutboundCatalog()
  const detail = useOutboundDetail(catalog, state)
  useOutboundDefaults(catalog, state, detail)
  const actions = useOutboundActions({ state, catalog, detail, invalid, t })
  return { ...state, ...catalog, ...detail, ...invalid, ...actions, t, add: (protocol: OutboundProtocolOption) => beginAddOutbound(catalog, state, protocol) }
}

export type XrayOutboundsEditor = ReturnType<typeof useXrayOutboundsEditor>
