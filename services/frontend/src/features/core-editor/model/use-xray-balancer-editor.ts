
import { arrayMove } from '@dnd-kit/sortable'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { createDefaultRoutingBalancer, getGeneratedRoutingBalancerFields } from '@waylane/xray-config-kit'
import type { Profile, Routing, RoutingBalancer, XrayGeneratedFormField } from '@waylane/xray-config-kit'
import { toast } from 'sonner'
import { validateBalancerForCommit } from '../lib/balancer-dialog-schema'
import { referencedBalancerTags, renameBalancerWithReferences } from '../lib/balancer-routing-topology'
import { profileDuplicateTagMessage, profileTagHasDuplicateUsage } from '../lib/profile-tag-uniqueness'
import { remapIndexAfterArrayMove } from '../lib/remap-index-after-move'
import { parseRoutingRuleFieldValue, routingBalancerFieldToString } from '../lib/xray-parity-value'
import { isBooleanParityField, type XrayProfileTagOptions } from '../ui/shared/xray-parity-form-control'
import { useCoreEditorStore } from './core-editor-store'
import { useSectionHeaderAddPulseEffect, type SectionHeaderAddPulse } from './use-section-header-add-pulse'
import { balancerRequiresObservation, collectOutboundSelectors, ensureObservationForProfile, uniqueNonEmptyTags, useXrayObservationDraft } from './use-xray-observation-draft'
import { useXrayPersistModifyGuard } from './use-xray-persist-modify-guard'

function defaultRouting(): Routing {
  return { domainStrategy: 'AsIs', rules: [] }
}

function replaceBalancer(profile: Profile, index: number, b: RoutingBalancer): Profile {
  const routing = profile.routing ?? defaultRouting()
  const list = [...(routing.balancers ?? [])]
  list[index] = b
  return { ...profile, routing: { ...routing, balancers: list } }
}

/** Xray balancer.strategy.type values (see `conf/router` balancing strategy). */
export const BALANCING_STRATEGY_TYPES = ['random', 'roundRobin', 'leastPing', 'leastLoad'] as const

function mergeBalancerPatch(balancer: RoutingBalancer, patch: Partial<RoutingBalancer>): RoutingBalancer {
  const next = { ...(balancer as unknown as Record<string, unknown>) }
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next as unknown as RoutingBalancer
}

function cloneBalancer(balancer: RoutingBalancer): RoutingBalancer {
  return JSON.parse(JSON.stringify(balancer)) as RoutingBalancer
}

type DialogMode = 'add' | 'edit'
export interface XrayBalancersSectionProps {
  headerAddPulse?: SectionHeaderAddPulse
  headerAddEpoch?: number
}

type Text = ReturnType<typeof useTranslation>['t']
type BalancerState = ReturnType<typeof useBalancerState>
type BalancerContext = ReturnType<typeof useBalancerContext>

function balancerScalarFields() {
  const specialFields = new Set(['strategy', 'selector', 'fallbackTag'])
  return getGeneratedRoutingBalancerFields().filter(field => !specialFields.has(field.json))
    .sort((a, b) => Number(isBooleanParityField(a)) - Number(isBooleanParityField(b)))
}

function useBalancerContext() {
  const profile = useCoreEditorStore(store => store.xrayProfile)
  const updateXrayProfile = useCoreEditorStore(store => store.updateXrayProfile)
  const profileTagOptions = useMemo<XrayProfileTagOptions>(() => ({
    outboundTags: uniqueNonEmptyTags(profile?.outbounds?.map(item => item.tag)),
    inboundTags: uniqueNonEmptyTags(profile?.inbounds?.map(item => item.tag)),
    balancerTags: uniqueNonEmptyTags(profile?.routing?.balancers?.map(item => item.tag)),
  }), [profile])
  const balancers = profile?.routing?.balancers ?? []
  const dialogScalarBalancerFields = useMemo(balancerScalarFields, [])
  return { profile, updateXrayProfile, profileTagOptions, balancers, dialogScalarBalancerFields }
}

function useBalancerState() {
  const [selected, setSelected] = useState(0)
  const [detailOpen, setDetailOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<DialogMode>('edit')
  const [draftBalancer, setDraftBalancer] = useState<RoutingBalancer | null>(null)
  const [editOriginalBalancer, setEditOriginalBalancer] = useState<RoutingBalancer | null>(null)
  const [blockAddWhileDraftOpen, setBlockAddWhileDraftOpen] = useState(false)
  const [selectorCommitError, setSelectorCommitError] = useState<string | null>(null)
  const form = useForm<Record<string, string>>({})
  const initialDraftRef = useRef<RoutingBalancer | null>(null)
  return {
    selected, setSelected, detailOpen, setDetailOpen, dialogMode, setDialogMode, draftBalancer, setDraftBalancer,
    editOriginalBalancer, setEditOriginalBalancer, blockAddWhileDraftOpen, setBlockAddWhileDraftOpen,
    selectorCommitError, setSelectorCommitError, form, initialDraftRef,
  }
}

function useBalancerReset(context: BalancerContext, state: BalancerState) {
  const profileRef = useRef(context.profile)
  profileRef.current = context.profile
  const { detailOpen, selected, dialogMode, draftBalancer, form, setSelectorCommitError } = state
  const { dialogScalarBalancerFields } = context
  useEffect(() => {
    if (!detailOpen || !profileRef.current) return
    const row = draftBalancer ?? profileRef.current.routing?.balancers?.[selected]
    if (!row) return
    form.reset(Object.fromEntries(dialogScalarBalancerFields.map(field => [field.json, routingBalancerFieldToString(row, field.json, field)])))
    setSelectorCommitError(null)
  }, [detailOpen, selected, dialogMode, draftBalancer, form, dialogScalarBalancerFields, setSelectorCommitError])
}

function discardPendingBalancer(state: BalancerState) {
  if (state.detailOpen && state.dialogMode === 'add' && state.draftBalancer !== null) {
    state.setBlockAddWhileDraftOpen(true)
    return true
  }
  return false
}

function beginAddBalancer(context: BalancerContext, state: BalancerState) {
  if (!context.profile || discardPendingBalancer(state)) return
  const next = createDefaultRoutingBalancer({ tag: `balancer-${context.balancers.length + 1}` })
  const created = { ...next, selector: [] }
  state.initialDraftRef.current = created
  state.setDraftBalancer(created)
  state.setDialogMode('add')
  state.setDetailOpen(true)
}

function beginEditBalancer(context: BalancerContext, state: BalancerState, index: number) {
  if (discardPendingBalancer(state)) return
  const cloned = cloneBalancer(context.balancers[index])
  state.setDraftBalancer(cloned)
  state.setDialogMode('edit')
  state.setEditOriginalBalancer(cloneBalancer(cloned))
  state.setSelected(index)
  state.setDetailOpen(true)
}

function changeBalancerDialog(state: BalancerState, open: boolean) {
  state.setDetailOpen(open)
  if (open) return
  state.setDialogMode('edit')
  state.setDraftBalancer(null)
  state.setEditOriginalBalancer(null)
}

function balancerTagDuplicate(profile: Profile | null, state: BalancerState, tag: string) {
  const source = state.dialogMode === 'edit' ? { owner: 'balancer' as const, index: state.selected } : undefined
  return profile && profileTagHasDuplicateUsage(profile, tag, source)
}

function setDuplicateTagError(state: BalancerState, t: Text, tag: string) {
  state.form.setError('tag', { type: 'validate', message: profileDuplicateTagMessage(t, tag) })
}

function validatedBalancer(context: BalancerContext, state: BalancerState, row: RoutingBalancer, t: Text): RoutingBalancer | null {
  const current = { ...row, tag: String(state.form.getValues('tag') ?? row.tag ?? '') }
  const parsed = validateBalancerForCommit(t, current)
  if (!parsed.success) {
    const errors = parsed.error.flatten().fieldErrors
    if (errors.tag?.[0]) state.form.setError('tag', { type: 'validate', message: errors.tag[0] })
    state.setSelectorCommitError(errors.selector?.[0] ?? null)
    return null
  }
  state.form.clearErrors()
  state.setSelectorCommitError(null)
  if (balancerTagDuplicate(context.profile, state, parsed.data.tag)) {
    setDuplicateTagError(state, t, parsed.data.tag)
    return null
  }
  return { ...row, tag: parsed.data.tag, selector: parsed.data.selector }
}

function withDefaultObservation(profile: Profile) {
  return ensureObservationForProfile(profile, collectOutboundSelectors(profile))
}

function commitNewBalancer(context: BalancerContext, state: BalancerState, assertAllowed: () => boolean, t: Text) {
  if (!state.draftBalancer) return
  const committed = validatedBalancer(context, state, state.draftBalancer, t)
  if (!committed || !assertAllowed()) return
  context.updateXrayProfile(profile => {
    const routing = profile.routing ?? defaultRouting()
    const next = { ...profile, routing: { ...routing, balancers: [...(routing.balancers ?? []), committed] } }
    return withDefaultObservation(next)
  })
  state.setSelected(context.balancers.length)
  changeBalancerDialog(state, false)
}

function commitEditedBalancer(context: BalancerContext, state: BalancerState, balancer: RoutingBalancer | undefined, t: Text) {
  if (state.dialogMode !== 'edit' || !balancer) return
  const committed = validatedBalancer(context, state, balancer, t)
  if (!committed) return
  context.updateXrayProfile(profile => {
    const next = renameBalancerWithReferences(profile, state.selected, committed)
    return balancerRequiresObservation(committed) ? withDefaultObservation(next) : next
  })
  changeBalancerDialog(state, false)
}

type PatchBalancer = (patch: Partial<RoutingBalancer>) => void

function applyBalancerPatch(context: BalancerContext, state: BalancerState, balancer: RoutingBalancer | undefined, patch: Partial<RoutingBalancer>) {
  if (!balancer) return
  if (patch.selector?.some(value => String(value).trim().length > 0)) state.setSelectorCommitError(null)
  if (state.draftBalancer !== null) {
    state.setDraftBalancer(mergeBalancerPatch(state.draftBalancer, patch))
    return
  }
  context.updateXrayProfile(profile => replaceBalancer(profile, state.selected, mergeBalancerPatch(balancer, patch)))
}

function changeBalancerField(state: BalancerState, t: Text, patch: PatchBalancer, field: XrayGeneratedFormField, input: string) {
  try {
    const { json } = field
    const { value } = parseRoutingRuleFieldValue(json, field, input)
    if (json !== 'tag') return
    const tag = String(value ?? '')
    patch({ tag })
    if (balancerTagDuplicate(useCoreEditorStore.getState().xrayProfile, state, tag)) setDuplicateTagError(state, t, tag)
    else state.form.clearErrors('tag')
  } catch {
    // Invalid text remains in the form without changing the draft.
  }
}

function changeBalancerStrategy(context: BalancerContext, state: BalancerState, balancer: RoutingBalancer | undefined, patch: PatchBalancer, value: string) {
  if (value === '__none') return patch({ strategy: undefined })
  patch({ strategy: { type: value, settings: balancer?.strategy?.type === value ? balancer.strategy.settings : undefined } })
  if (state.dialogMode === 'edit' && (value === 'leastPing' || value === 'leastLoad')) {
    context.updateXrayProfile(withDefaultObservation)
  }
}

function updateBalancerList(profile: Profile, update: (rows: RoutingBalancer[]) => RoutingBalancer[] | undefined) {
  const routing = profile.routing ?? defaultRouting()
  return { ...profile, routing: { ...routing, balancers: update([...(routing.balancers ?? [])]) } }
}

function removeBalancerRows(context: BalancerContext, state: BalancerState, indices: number[], t: Text) {
  if (!context.profile) return
  const referenced = referencedBalancerTags(context.profile, indices)
  if (referenced.length) {
    toast.error(t('coreEditor.topology.reassignBeforeDelete', {
      defaultValue: 'Сначала переназначьте правила Routing, использующие балансировщик: {{tags}}', tags: referenced.join(', '),
    }))
    return
  }
  const removed = new Set(indices)
  context.updateXrayProfile(profile => updateBalancerList(profile, rows => {
    const result = rows.filter((_, index) => !removed.has(index))
    return result.length ? result : undefined
  }))
  state.setSelected(0)
}

function balancerCatalog(context: BalancerContext, state: BalancerState, t: Text) {
  return {
    editAt: (index: number) => beginEditBalancer(context, state, index),
    removeAt: (index: number) => removeBalancerRows(context, state, [index], t),
    removeMany: (indices: number[]) => removeBalancerRows(context, state, indices, t),
    reorder: (from: number, to: number) => {
      context.updateXrayProfile(profile => updateBalancerList(profile, rows => arrayMove(rows, from, to)))
      state.setSelected(selected => remapIndexAfterArrayMove(selected, from, to))
    },
  }
}

function useBalancerActions(context: BalancerContext, state: BalancerState, balancer: RoutingBalancer | undefined, t: Text) {
  const { assertNoPersistBlockingErrors } = useXrayPersistModifyGuard()
  const patch = (change: Partial<RoutingBalancer>) => applyBalancerPatch(context, state, balancer, change)
  return {
    patchBalancer: patch,
    onFieldChange: (field: XrayGeneratedFormField, input: string) => changeBalancerField(state, t, patch, field, input),
    onStrategyChange: (value: string) => changeBalancerStrategy(context, state, balancer, patch, value),
    commitAddBalancer: () => commitNewBalancer(context, state, assertNoPersistBlockingErrors, t),
    commitEditBalancer: () => commitEditedBalancer(context, state, balancer, t),
    handleDetailOpenChange: (open: boolean) => changeBalancerDialog(state, open),
  }
}

export function useXrayBalancerEditor({ headerAddPulse, headerAddEpoch }: XrayBalancersSectionProps) {
  const { t } = useTranslation()
  const context = useBalancerContext()
  const state = useBalancerState()
  const balancer = state.draftBalancer ?? context.balancers[state.selected]
  const actions = useBalancerActions(context, state, balancer, t)
  useBalancerReset(context, state)
  useSectionHeaderAddPulseEffect(headerAddPulse, headerAddEpoch, 'balancers', () => beginAddBalancer(context, state))
  const observation = useXrayObservationDraft(context)
  return { ...context, ...state, ...actions, ...balancerCatalog(context, state, t), balancer, observation }
}

export type XrayBalancerEditor = ReturnType<typeof useXrayBalancerEditor>
