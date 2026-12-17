
import { arrayMove } from '@dnd-kit/sortable'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { createDefaultRoutingRule, getRoutingRuleFormCapabilities } from '@waylane/xray-config-kit'
import type { Issue, Profile, Routing, RoutingRule, XrayGeneratedFormField } from '@waylane/xray-config-kit'
import { profileDuplicateTagMessage, profileTagHasDuplicateUsage } from '../lib/profile-tag-uniqueness'
import { remapIndexAfterArrayMove } from '../lib/remap-index-after-move'
import { collectRoutingRuleDialogFormErrors, collectRoutingRuleDialogIssues, routingRuleDialogHasBlockingErrors } from '../lib/routing-rule-dialog-validation'
import { parseRoutingRuleFieldValue, routingRuleFieldToString } from '../lib/xray-parity-value'
import { routingActionTargetPatch } from '../lib/routing-action-target'
import { useCoreEditorStore } from './core-editor-store'
import { useSectionHeaderAddPulseEffect, type SectionHeaderAddPulse } from './use-section-header-add-pulse'
import { isBooleanParityField } from '../ui/shared/xray-parity-form-control'
import { useXrayPersistModifyGuard } from './use-xray-persist-modify-guard'

function defaultRouting(): Routing {
  return { domainStrategy: 'AsIs', rules: [] }
}

function replaceRule(profile: Profile, index: number, rule: RoutingRule): Profile {
  const routing = profile.routing ?? defaultRouting()
  const rules = [...routing.rules]
  rules[index] = rule
  return { ...profile, routing: { ...routing, rules } }
}

export function routingRuleAsRecord(r: RoutingRule): Record<string, unknown> {
  return r as unknown as Record<string, unknown>
}

function cloneRoutingRule(rule: RoutingRule): RoutingRule {
  return JSON.parse(JSON.stringify(rule)) as RoutingRule
}

function mergeRoutingRulePatch(rule: RoutingRule, patch: Partial<RoutingRule>): RoutingRule {
  const next = { ...routingRuleAsRecord(rule) }
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next as unknown as RoutingRule
}

const SKIP_ROUTING_KEYS = new Set(['type'])

const ROUTING_SECTIONS = [
  {
    id: 'routing-action',
    keys: ['outboundTag', 'balancerTag'],
  },
  {
    id: 'match-conditions',
    keys: ['inboundTag', 'domain', 'domains', 'ip', 'port', 'sourcePort', 'sourceIP', 'source', 'localIP', 'localPort', 'network', 'protocol', 'user', 'vlessRoute', 'process'],
  },
  {
    id: 'advanced',
    keys: ['attrs', 'webhook'],
  },
  {
    id: 'identification',
    keys: ['ruleTag'],
  },
] as const

type RoutingSectionId = (typeof ROUTING_SECTIONS)[number]['id']

/**
 * Groups fieldOrder keys into sections.
 * Keys not found in any section list are appended to 'match-conditions'.
 * Returns only sections that have at least one field.
 */
/** Ensures outbound/balancer tags appear in the form even if parity field order omits them. */
function mergeCriticalRoutingKeys(order: readonly string[], defs: Record<string, XrayGeneratedFormField>): string[] {
  const critical = ['outboundTag', 'balancerTag'] as const
  const next = [...order]
  const missing = critical.filter(k => defs[k] != null && !next.includes(k))
  return missing.length === 0 ? next : [...missing, ...next]
}

const routingSectionByKey = new Map<string, RoutingSectionId>(
  ROUTING_SECTIONS.flatMap(section => section.keys.map(key => [key, section.id] as const)),
)

function buildSectionedFields(fieldOrder: readonly string[]): Map<RoutingSectionId, string[]> {
  const result = new Map<RoutingSectionId, string[]>(ROUTING_SECTIONS.map(section => [section.id, []]))
  for (const key of fieldOrder) {
    if (!SKIP_ROUTING_KEYS.has(key)) result.get(routingSectionByKey.get(key) ?? 'match-conditions')!.push(key)
  }
  const matchKeys = result.get('match-conditions')!
  if (matchKeys.includes('inboundTag')) result.set('match-conditions', ['inboundTag', ...matchKeys.filter(key => key !== 'inboundTag')])
  return result
}

type DialogMode = 'add' | 'edit'

export interface XrayRoutingSectionProps {
  headerAddPulse?: SectionHeaderAddPulse
  headerAddEpoch?: number
}

type RoutingForm = UseFormReturn<Record<string, string>>
type RoutingCaps = ReturnType<typeof getRoutingRuleFormCapabilities>
type Translate = ReturnType<typeof useTranslation>['t']

function useRoutingCapabilities(profile: Profile | null) {
  const routingCaps = useMemo(() => resolveRoutingCapabilities(profile), [profile])
  const profileTagOptions = useMemo(() => ({
    outboundTags: routingCaps.outboundTags, inboundTags: routingCaps.inboundTags, balancerTags: routingCaps.balancerTags,
  }), [routingCaps])
  const sectionedFields = useMemo(() => buildSectionedFields(routingCaps.fieldOrder), [routingCaps.fieldOrder])
  const defaultOpenAccordion = [...sectionedFields].find(([, keys]) => keys.length > 0)?.[0] ?? 'identification'
  return { routingCaps, profileTagOptions, sectionedFields, defaultOpenAccordion }
}

function resolveRoutingCapabilities(profile: Profile | null): RoutingCaps {
  const caps = getRoutingRuleFormCapabilities(profile ? { profile } : undefined)
  const sorted = [...caps.fieldOrder].sort((a, b) => Number(isRoutingBoolean(caps.fieldDefinitions[a])) - Number(isRoutingBoolean(caps.fieldDefinitions[b])))
  return { ...caps, fieldOrder: mergeCriticalRoutingKeys(sorted, caps.fieldDefinitions) }
}

function isRoutingBoolean(field: XrayGeneratedFormField | undefined) {
  return field ? isBooleanParityField(field) : false
}

function useRoutingState() {
  const [selected, setSelected] = useState(0)
  const [detailOpen, setDetailOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<DialogMode>('edit')
  const [draftRule, setDraftRule] = useState<RoutingRule | null>(null)
  const [editOriginalRule, setEditOriginalRule] = useState<RoutingRule | null>(null)
  const [blockAddWhileDraftOpen, setBlockAddWhileDraftOpen] = useState(false)
  const [ruleDialogIssues, setRuleDialogIssues] = useState<Issue[]>([])
  const form = useForm<Record<string, string>>({})
  const initialDraftRef = useRef<RoutingRule | null>(null)
  return {
    selected, setSelected, detailOpen, setDetailOpen, dialogMode, setDialogMode, draftRule, setDraftRule,
    editOriginalRule, setEditOriginalRule, blockAddWhileDraftOpen, setBlockAddWhileDraftOpen,
    ruleDialogIssues, setRuleDialogIssues, form, initialDraftRef,
  }
}

type RoutingState = ReturnType<typeof useRoutingState>
type RoutingUpdate = ReturnType<typeof useRoutingProfile>['updateXrayProfile']

function useRoutingProfile() {
  const profile = useCoreEditorStore(store => store.xrayProfile)
  const updateXrayProfile = useCoreEditorStore(store => store.updateXrayProfile)
  return { profile, updateXrayProfile }
}

function resetFields(form: RoutingForm, caps: RoutingCaps, rule: RoutingRule) {
  const next: Record<string, string> = {}
  for (const key of caps.fieldOrder) {
    const def = caps.fieldDefinitions[key]
    if (def) next[key] = routingRuleFieldToString(rule, key, def)
  }
  form.reset(next)
}

function useRoutingReset(state: RoutingState, profile: Profile | null, caps: RoutingCaps) {
  const profileRef = useRef(profile)
  const capsRef = useRef(caps)
  profileRef.current = profile
  capsRef.current = caps
  const { detailOpen, selected, dialogMode, draftRule, form, setRuleDialogIssues } = state
  useEffect(() => {
    if (!detailOpen) return
    setRuleDialogIssues([])
    form.clearErrors('tag')
    const currentProfile = profileRef.current
    if (!currentProfile) return
    const rule = draftRule ?? currentProfile.routing?.rules?.[selected]
    if (rule) resetFields(form, capsRef.current, rule)
  }, [detailOpen, selected, dialogMode, draftRule, form, setRuleDialogIssues])
}

function finalizeDetailClose(state: RoutingState) {
  state.setDetailOpen(false)
  state.setDialogMode('edit')
  state.setDraftRule(null)
  state.setEditOriginalRule(null)
}

function isUnaddedDraft({ detailOpen, dialogMode, draftRule }: RoutingState) {
  return detailOpen && dialogMode === 'add' && draftRule !== null
}

function useRoutingDialog(state: RoutingState, rules: RoutingRule[], hasProfile: boolean, { headerAddPulse, headerAddEpoch }: XrayRoutingSectionProps) {
  const beginAddRule = useCallback(() => {
    if (!hasProfile) return
    if (isUnaddedDraft(state)) return state.setBlockAddWhileDraftOpen(true)
    const nextRule = createDefaultRoutingRule({})
    state.initialDraftRef.current = nextRule
    state.setDraftRule(nextRule)
    state.setDialogMode('add')
    state.setDetailOpen(true)
  }, [hasProfile, state])
  useSectionHeaderAddPulseEffect(headerAddPulse, headerAddEpoch, 'routing', beginAddRule)
  return {
    onDetailOpenChange: (open: boolean) => open ? state.setDetailOpen(true) : finalizeDetailClose(state),
    editAt: (index: number) => beginEditRule(state, rules, index),
  }
}

function beginEditRule(state: RoutingState, rules: RoutingRule[], index: number) {
  if (isUnaddedDraft(state)) return state.setBlockAddWhileDraftOpen(true)
  const cloned = cloneRoutingRule(rules[index])
  state.setDraftRule(cloned)
  state.setDialogMode('edit')
  state.setEditOriginalRule(cloneRoutingRule(cloned))
  state.setSelected(index)
  state.setDetailOpen(true)
}

function validateRoutingRuleForm(form: RoutingForm, t: Translate) {
  const errors = collectRoutingRuleDialogFormErrors(form.getValues(), t)
  form.clearErrors()
  for (const error of errors) form.setError(error.name, { type: 'validate', message: error.message })
  return errors.length === 0
}

function validateRoutingTag(state: RoutingState, profile: Profile | null, t: Translate, tag: string) {
  const owner = state.dialogMode === 'edit' ? { owner: 'routingRule' as const, index: state.selected } : undefined
  if (tag && profile && profileTagHasDuplicateUsage(profile, tag, owner)) {
    state.form.setError('tag', { type: 'validate', message: profileDuplicateTagMessage(t, tag) })
    return false
  }
  return true
}

function validateRuleIssues(state: RoutingState, rule: RoutingRule, caps: RoutingCaps, t: Translate) {
  const issues = collectRoutingRuleDialogIssues(rule, { outboundTags: caps.outboundTags, balancerTags: caps.balancerTags, t })
  const blocking = routingRuleDialogHasBlockingErrors(issues)
  state.setRuleDialogIssues(blocking ? issues : [])
  return !blocking
}

interface RuleEditing {
  profile: Profile | null
  state: RoutingState
  update: RoutingUpdate
  caps: RoutingCaps
  t: Translate
  rule: RoutingRule | undefined
  rules: RoutingRule[]
}

function commitNewRule(context: RuleEditing, assertNoPersistBlockingErrors: () => boolean) {
  const { profile, state, update, caps, t, rules } = context
  const { draftRule, form } = state
  if (!draftRule || !validateRoutingRuleForm(form, t)) return
  const tag = String(routingRuleAsRecord(draftRule).tag ?? '').trim()
  if (!validateRoutingTag(state, profile, t, tag) || !assertNoPersistBlockingErrors()) return
  if (!validateRuleIssues(state, draftRule, caps, t)) return
  update(profile => appendRoutingRule(profile, draftRule))
  state.setSelected(rules.length)
  finalizeDetailClose(state)
}

function appendRoutingRule(profile: Profile, rule: RoutingRule) {
  const routing = profile.routing ?? defaultRouting()
  return { ...profile, routing: { ...routing, rules: [...routing.rules, rule] } }
}

function commitEditedRule({ profile, state, update, caps, t, rule }: RuleEditing) {
  if (state.dialogMode !== 'edit' || !rule || !validateRoutingRuleForm(state.form, t)) return
  const tag = String(routingRuleAsRecord(rule).tag ?? '').trim()
  if (!validateRoutingTag(state, profile, t, tag) || !validateRuleIssues(state, rule, caps, t)) return
  update(profile => replaceRule(profile, state.selected, rule))
  finalizeDetailClose(state)
}

function patchRule({ state, rule, update }: RuleEditing, patch: Partial<RoutingRule>) {
  state.setRuleDialogIssues([])
  if (state.draftRule) {
    state.setDraftRule(mergeRoutingRulePatch(state.draftRule, patch))
    return
  }
  if (rule) update(profile => replaceRule(profile, state.selected, mergeRoutingRulePatch(rule, patch)))
}

function updateExclusiveTargets(form: RoutingForm, key: string, value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return
  if (key === 'outboundTag') form.setValue('balancerTag', '')
  if (key === 'balancerTag') form.setValue('outboundTag', '')
}

function updateRoutingField(context: RuleEditing, key: string, def: XrayGeneratedFormField, input: string) {
  try {
    const { state, t } = context
    const { value, clearDomains, clearDomain } = parseRoutingRuleFieldValue(key, def, input)
    const patch = routingActionTargetPatch(key, value)
    updateExclusiveTargets(state.form, key, value)
    if (clearDomains) patch.domains = undefined
    if (clearDomain) patch.domain = undefined
    patchRule(context, patch as Partial<RoutingRule>)
    if (key === 'tag' && validateRoutingTag(state, useCoreEditorStore.getState().xrayProfile, t, String(value ?? '').trim())) {
      state.form.clearErrors('tag')
    }
  } catch {
    // Invalid JSON does not change the routing rule until parse succeeds.
  }
}

function useRoutingActions(context: RuleEditing) {
  const { assertNoPersistBlockingErrors } = useXrayPersistModifyGuard()
  const { update, state } = context
  return {
    commitAddRule: () => commitNewRule(context, assertNoPersistBlockingErrors),
    commitEditRule: () => commitEditedRule(context),
    onFieldChange: (key: string, def: XrayGeneratedFormField, input: string) => updateRoutingField(context, key, def, input),
    removeAt: (index: number) => removeRoutingRules(update, state, [index]),
    removeMany: (indices: number[]) => removeRoutingRules(update, state, indices),
    reorder: (from: number, to: number) => reorderRoutingRules(update, state, from, to),
  }
}

function removeRoutingRules(update: RoutingUpdate, state: RoutingState, indices: number[]) {
  const removed = new Set(indices)
  update(profile => {
    const routing = profile.routing ?? defaultRouting()
    return { ...profile, routing: { ...routing, rules: routing.rules.filter((_, index) => !removed.has(index)) } }
  })
  state.setSelected(0)
}

function reorderRoutingRules(update: RoutingUpdate, state: RoutingState, from: number, to: number) {
  update(profile => {
    const routing = profile.routing ?? defaultRouting()
    return { ...profile, routing: { ...routing, rules: arrayMove(routing.rules, from, to) } }
  })
  state.setSelected(selected => remapIndexAfterArrayMove(selected, from, to))
}

export function useXrayRoutingEditor(props: XrayRoutingSectionProps) {
  const { t } = useTranslation()
  const { profile, updateXrayProfile } = useRoutingProfile()
  const state = useRoutingState()
  const caps = useRoutingCapabilities(profile)
  const rules = (profile?.routing ?? defaultRouting()).rules
  const rule = state.draftRule ?? rules[state.selected]
  const dialog = useRoutingDialog(state, rules, !!profile, props)
  useRoutingReset(state, profile, caps.routingCaps)
  const actions = useRoutingActions({ profile, state, caps: caps.routingCaps, update: updateXrayProfile, t, rule, rules })
  return { ...caps, ...state, ...dialog, ...actions, profile, rules, rule }
}

export type XrayRoutingEditor = ReturnType<typeof useXrayRoutingEditor>
