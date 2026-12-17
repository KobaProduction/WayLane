
import { arrayMove } from '@dnd-kit/sortable'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { createDefaultOutbound, generateXrayOutboundFromUri, getOutboundFieldVisibility, getOutboundFormCapabilities, type Outbound } from '@waylane/xray-config-kit'
import { useCoreEditorStore } from '../../model/core-editor-store'
import { useSectionHeaderAddPulseEffect, type SectionHeaderAddPulse } from '../../model/use-section-header-add-pulse'
import { useXrayPersistModifyGuard } from '../../model/use-xray-persist-modify-guard'
import { profileDuplicateTagMessage, profileTagHasDuplicateUsage } from '../../lib/profile-tag-uniqueness'
import { remapIndexAfterArrayMove } from '../../lib/remap-index-after-move'
import { outboundStreamTransportName } from '../../lib/outbound-stream-dynamic'
import { outboundStreamAccordionBlockingIssues, streamFieldIssuesForOutbound, streamIssueSetKey } from '../../lib/stream-form-fields'
import {
  flattenOutboundSettings, mergeEditorBodyIntoOutbound, normalizeOutboundShareUriForImport, normalizeSettingsFromEditor,
  outboundEditorBodyFromOutbound, stripEmptyStreamSettingsFromRecord, stripSparseOutboundEnvelope,
} from '../../lib/outbound-editor-json'
import { guardStreamFormsCommit } from './stream-form-validity'
import { K_TAG, OUTBOUND_NO_GENERIC_STREAM_UI, buildOutboundDetailFormValues, cloneOutbound,
  getOutboundStreamSettingsRecord, orderedSettingKeys, sanitizeOutboundForState, switchOutboundProtocol } from './outbound-section-values'
import { collectOutboundRequiredIssues, applyOutboundValidationIssuesToForm, type OutboundText } from './outbound-required-fields'
import { replaceOutbound, removeOutbound, updateOutbounds } from './outbound-profile-list'

type DialogMode = 'add' | 'edit'
export type OutboundDialogTab = 'form' | 'json'
type LatencyTestScope = { mode: 'single'; outboundTag: string } | { mode: 'all' }

export interface XrayOutboundsSectionProps {
  headerAddPulse?: SectionHeaderAddPulse
  headerAddEpoch?: number
}

function useOutboundNavigation() {
  const [outboundDialogTab, setOutboundDialogTab] = useState<OutboundDialogTab>('form')
  const [outboundJsonText, setOutboundJsonText] = useState('')
  const [uriDraft, setUriDraft] = useState('')
  const [latencyTestScope, setLatencyTestScope] = useState<LatencyTestScope | null>(null)
  return { outboundDialogTab, setOutboundDialogTab, outboundJsonText, setOutboundJsonText, uriDraft, setUriDraft, latencyTestScope, setLatencyTestScope }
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
  const showOutboundStackedAccordions = managed && (streamVisible || 'mux' in ob || 'proxySettings' in ob)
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

function resetOutboundNavigation(state: PanelState) {
  state.setOutboundDialogTab('form')
  state.setOutboundJsonText('')
  state.setUriDraft('')
}

function beginAddOutbound(catalog: Catalog, state: PanelState) {
  if (!catalog.profile || shouldFinishDraft(state)) return
  const created = stripSparseOutboundEnvelope(createDefaultOutbound({ protocol: 'vless', tag: '' }) as Record<string, unknown>) as Outbound
  state.initialDraftRef.current = created
  state.setDraftOutbound(created)
  state.setDialogMode('add')
  resetOutboundNavigation(state)
  state.setDetailOpen(true)
}

function beginEditOutbound(catalog: Catalog, state: PanelState, index: number) {
  if (shouldFinishDraft(state)) return
  const cloned = cloneOutbound(catalog.outbounds[index])
  state.setDraftOutbound(cloned)
  state.setDialogMode('edit')
  state.setEditOriginalOutbound(cloneOutbound(cloned))
  state.setSelected(index)
  resetOutboundNavigation(state)
  state.setDetailOpen(true)
}

function closeOutboundDetail(state: PanelState, invalid: StreamFields) {
  resetOutboundNavigation(state)
  state.setDetailOpen(false)
  state.setDialogMode('edit')
  state.setDraftOutbound(null)
  state.setEditOriginalOutbound(null)
  invalid.resetInvalidInputs()
}

function changeDetailOpen(state: PanelState, invalid: StreamFields, open: boolean) {
  if (!open) return closeOutboundDetail(state, invalid)
  resetOutboundNavigation(state)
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

function decodeOutboundJson(outbound: Outbound, json: string, t: OutboundText) {
  try {
    return mergeEditorBodyIntoOutbound(outbound, JSON.parse(json) as Record<string, unknown>)
  } catch {
    toast.error(t('coreEditor.outbound.jsonInvalid', { defaultValue: 'Fix JSON errors before leaving the JSON tab.' }))
    return null
  }
}

function selectOutboundTab(context: OutboundContext, next: OutboundDialogTab) {
  const { state, detail, t } = context
  const { ob } = detail
  if (next === 'form' && state.outboundDialogTab === 'json' && ob && ob.protocol !== 'unmanaged') {
    const parsed = decodeOutboundJson(ob, state.outboundJsonText, t)
    if (!parsed) return
    patchOutbound(context, parsed)
  }
  if (next === 'json' && ob) state.setOutboundJsonText(JSON.stringify(outboundEditorBodyFromOutbound(ob), null, 2))
  state.setOutboundDialogTab(next)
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
    state.setOutboundJsonText(JSON.stringify(outboundEditorBodyFromOutbound(normalized), null, 2))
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

function reportDuplicateTag(context: OutboundContext, tag: string, jsonMode: boolean) {
  if (!isTagDuplicate(context, tag)) return false
  if (jsonMode) toast.error(profileDuplicateTagMessage(context.t, tag))
  else setDuplicateTagError(context, tag)
  return true
}

function validateOutboundCommit(context: OutboundContext, row: Outbound) {
  const { t, state, invalid } = context
  const jsonMode = state.outboundDialogTab === 'json'
  const issues = collectOutboundRequiredIssues(row, t)
  if (issues.length > 0) {
    applyOutboundValidationIssuesToForm(issues, state.form, t, jsonMode)
    return false
  }
  if (!guardStreamFormsCommit(t, invalid.hasInvalidStreamInputs, () => streamFieldIssuesForOutbound(row))) return false
  return !reportDuplicateTag(context, String(row.tag ?? '').trim(), jsonMode)
}

function commitAddOutbound(context: OutboundContext, assertAllowed: () => boolean) {
  const { state, catalog, invalid, t } = context
  const { draftOutbound, outboundDialogTab, outboundJsonText, form } = state
  if (!draftOutbound || draftOutbound.protocol === 'unmanaged') return
  const jsonMode = outboundDialogTab === 'json'
  const row = jsonMode ? decodeOutboundJson(draftOutbound, outboundJsonText, t) : draftOutbound
  if (!row || !assertAllowed()) return
  const tag = jsonMode ? String(row.tag ?? '').trim() : (form.getValues(K_TAG) ?? '').trim()
  const normalized = normalizeOutboundCommit(row, tag)
  if (!validateOutboundCommit(context, normalized)) return
  catalog.updateXrayProfile(profile => updateOutbounds(profile, current => [...current, normalized]))
  state.setSelected(catalog.outbounds.length)
  closeOutboundDetail(state, invalid)
}

function editCommitCandidate({ state, t }: OutboundContext, ob: Outbound) {
  if (state.outboundDialogTab !== 'json') return normalizeOutboundCommit(ob, (state.form.getValues(K_TAG) ?? '').trim())
  const parsed = decodeOutboundJson(ob, state.outboundJsonText, t)
  if (!parsed) return null
  const normalized = stripEmptyStreamSettingsFromRecord(parsed as Record<string, unknown>) as Outbound
  const tag = String(normalized.tag ?? '').trim()
  return normalized.tag === tag ? normalized : { ...normalized, tag } as Outbound
}

function commitEditOutbound(context: OutboundContext) {
  const { state, detail: { ob }, catalog, invalid } = context
  if (state.dialogMode !== 'edit' || !ob) return
  const normalized = editCommitCandidate(context, ob)
  if (!normalized || !validateOutboundCommit(context, normalized)) return
  catalog.updateXrayProfile(profile => replaceOutbound(profile, state.selected, normalized))
  closeOutboundDetail(state, invalid)
}

function outboundTableActions({ state, catalog }: OutboundContext) {
  return {
    beginEdit: (index: number) => beginEditOutbound(catalog, state, index),
    removeAt: (index: number) => {
      catalog.updateXrayProfile(profile => removeOutbound(profile, index))
      state.setSelected(0)
    },
    removeMany: (indices: number[]) => {
      const rm = new Set(indices)
      catalog.updateXrayProfile(profile => updateOutbounds(profile, current => current.filter((_, idx) => !rm.has(idx))))
      state.setSelected(0)
    },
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
    changeTab: (value: string) => selectOutboundTab(context, value as OutboundDialogTab),
    handleDetailOpenChange: (open: boolean) => changeDetailOpen(state, invalid, open),
    handleUriImport: () => importOutboundUri(context),
    commitAddOutbound: () => commitAddOutbound(context, assertNoPersistBlockingErrors),
    commitEditOutbound: () => commitEditOutbound(context),
  }
}

export function useXrayOutboundsEditor({ headerAddPulse, headerAddEpoch }: XrayOutboundsSectionProps) {
  const { t } = useTranslation()
  const state = useOutboundPanelState()
  const invalid = useUnparsedStreamFields()
  const catalog = useOutboundCatalog()
  const detail = useOutboundDetail(catalog, state)
  useOutboundDefaults(catalog, state, detail)
  useSectionHeaderAddPulseEffect(headerAddPulse, headerAddEpoch, 'outbounds', () => beginAddOutbound(catalog, state))
  const actions = useOutboundActions({ state, catalog, detail, invalid, t })
  return { ...state, ...catalog, ...detail, ...invalid, ...actions, t }
}

export type XrayOutboundsEditor = ReturnType<typeof useXrayOutboundsEditor>
