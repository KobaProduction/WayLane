
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { JsonObject, JsonValue, Profile, RoutingBalancer } from '@waylane/xray-config-kit'

export function uniqueNonEmptyTags(tags: (string | undefined)[] | undefined): string[] {
  return [...new Set((tags ?? []).filter((t): t is string => typeof t === 'string' && t.trim() !== ''))]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function compactJsonObject(settings: Record<string, JsonValue | undefined>): JsonObject | undefined {
  const next: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined) continue
    next[key] = value
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function mutableJsonObject(value: JsonObject | undefined): Record<string, JsonValue | undefined> {
  return isRecord(value) ? { ...(value as Record<string, JsonValue | undefined>) } : {}
}


function cloneJsonObject(value: JsonObject | undefined): JsonObject | undefined {
  return value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as JsonObject)
}

export function parseOptionalNumber(raw: string): number | undefined {
  const value = raw.trim()
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function readJsonObject(value: unknown): JsonObject | undefined {
  return isRecord(value) ? (value as JsonObject) : undefined
}

function readTopLevelObject(profile: Profile, key: string): JsonObject | undefined {
  return readJsonObject(profile.raw?.topLevel?.[key])
}

function setTopLevelValue(profile: Profile, key: string, value: JsonValue | undefined): Profile {
  const topLevel: Record<string, JsonValue> = { ...(profile.raw?.topLevel ?? {}) }
  if (value === undefined) delete topLevel[key]
  else topLevel[key] = value

  const source = readJsonObject(profile.raw?.source)
  const nextSource = source ? { ...source } : undefined
  if (nextSource) {
    if (value === undefined) delete nextSource[key]
    else nextSource[key] = value
  }

  return {
    ...profile,
    raw: {
      ...(profile.raw ?? {}),
      topLevel: Object.keys(topLevel).length > 0 ? topLevel : undefined,
      ...(nextSource ? { source: Object.keys(nextSource).length > 0 ? nextSource : undefined } : {}),
    },
  } as Profile
}

export function readStringProperty(obj: JsonObject | undefined, key: string, fallbackKey?: string): string {
  const value = obj?.[key]
  if (typeof value === 'string') return value
  const fallback = fallbackKey ? obj?.[fallbackKey] : undefined
  return typeof fallback === 'string' ? fallback : ''
}

export function readNumberProperty(obj: JsonObject | undefined, key: string): string {
  const value = obj?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

export function readBooleanProperty(obj: JsonObject | undefined, key: string): boolean {
  return obj?.[key] === true
}

export function readStringArrayProperty(obj: JsonObject | undefined, key: string): string[] {
  const value = obj?.[key]
  if (!Array.isArray(value)) return []
  return value.map(item => String(item).trim()).filter(Boolean)
}

function defaultObservatory(subjectSelector: string[] = []): JsonObject {
  return {
    subjectSelector,
    probeURL: 'https://www.google.com/generate_204',
    probeInterval: '10m',
    enableConcurrency: true,
  }
}

function defaultBurstObservatory(subjectSelector: string[] = []): JsonObject {
  return {
    subjectSelector,
    pingConfig: {
      destination: 'https://www.google.com/generate_204',
      connectivity: 'https://www.google.com/generate_204',
      interval: '1m',
      sampling: 10,
      timeout: '5s',
      httpMethod: 'HEAD',
    },
  }
}

/** Outbound protocols that should never be auto-included as observation subjects (no useful probe target). */
const OBSERVATION_EXCLUDED_PROTOCOLS = new Set(['blackhole', 'dns', 'loopback'])

export function collectOutboundSelectors(profile: Profile): string[] {
  const observable = (profile.outbounds ?? []).filter(outbound => !OBSERVATION_EXCLUDED_PROTOCOLS.has(outbound.protocol as string))
  return uniqueNonEmptyTags(observable.map(outbound => outbound.tag))
}

export function balancerRequiresObservation(balancer: RoutingBalancer | undefined): boolean {
  const strategy = balancer?.strategy?.type
  return strategy === 'leastPing' || strategy === 'leastLoad'
}

function profileHasLeastPingBalancer(profile: Profile): boolean {
  return (profile.routing?.balancers ?? []).some(balancer => balancer.strategy?.type === 'leastPing')
}

function profileHasObservation(profile: Profile): boolean {
  return readTopLevelObject(profile, 'observatory') !== undefined || readTopLevelObject(profile, 'burstObservatory') !== undefined
}

export function ensureObservationForProfile(profile: Profile, selector: string[]): Profile {
  if (profileHasObservation(profile)) return profile
  // Observatory needs a `leastPing` balancer somewhere in the profile to be useful;
  // otherwise default to `burstObservatory`, which works for any strategy that benefits from probes.
  const key: 'observatory' | 'burstObservatory' = profileHasLeastPingBalancer(profile) ? 'observatory' : 'burstObservatory'
  const value = defaultObservationFor(key, selector)
  return setTopLevelValue(profile, key, value)
}

export type ObservationTab = 'observatory' | 'burstObservatory'
type ObservationDraft = {
  observatory?: JsonObject
  burstObservatory?: JsonObject
}

type Text = ReturnType<typeof useTranslation>['t']
type ObservationContext = { profile: Profile | null; balancers: { length: number }; updateXrayProfile: (updater: (profile: Profile) => Profile) => void }
type JsonPatch = Record<string, JsonValue | undefined>

function observationSnapshot(profile: Profile | null): ObservationDraft {
  if (!profile) return {}
  return { observatory: readTopLevelObject(profile, 'observatory'), burstObservatory: readTopLevelObject(profile, 'burstObservatory') }
}

function cloneObservationDraft(current: ObservationDraft): ObservationDraft {
  return { observatory: cloneJsonObject(current.observatory), burstObservatory: cloneJsonObject(current.burstObservatory) }
}

function applyObservationPatch(object: JsonObject | undefined, patch: JsonPatch) {
  const values = mutableJsonObject(object)
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) delete values[field]
    else values[field] = value
  }
  return compactJsonObject(values)
}

function applyBurstPingPatch(draft: ObservationDraft, patch: JsonPatch): ObservationDraft {
  const burst = mutableJsonObject(draft.burstObservatory)
  burst.pingConfig = applyObservationPatch(readJsonObject(burst.pingConfig), patch) ?? {}
  return { ...draft, burstObservatory: compactJsonObject(burst) }
}

function useObservationState(context: ObservationContext) {
  const [observationTab, setObservationTab] = useState<ObservationTab>('observatory')
  const [observationDialogOpen, setObservationDialogOpen] = useState(false)
  const [observationDraft, setObservationDraft] = useState<ObservationDraft | null>(null)
  const observation = observationSnapshot(context.profile)
  const createDraft = () => cloneObservationDraft(observation)
  const openDialog = () => {
    setObservationDraft(createDraft())
    setObservationDialogOpen(true)
  }
  return {
    observationTab, setObservationTab, observationDialogOpen, observationDraft, openDialog,
    setObservationDialogOpen, setObservationDraft, createDraft,
    observationEnabled: observation.observatory !== undefined || observation.burstObservatory !== undefined,
  }
}

type ObservationState = ReturnType<typeof useObservationState>

function activeObservationTab(tab: ObservationTab, draft: ObservationDraft) {
  if (tab === 'observatory' && draft.observatory === undefined && draft.burstObservatory !== undefined) return 'burstObservatory'
  if (tab === 'burstObservatory' && draft.burstObservatory === undefined && draft.observatory !== undefined) return 'observatory'
  return tab
}

function observationConstraints(draft: ObservationDraft, context: ObservationContext, t: Text) {
  const { observatory, burstObservatory } = draft
  const requiresObservationSource = context.balancers.length > 0
  const requiredReason = requiresObservationSource ? t('coreEditor.balancer.observationRequiredWithBalancers', {
    defaultValue: 'At least one observation source must stay enabled while this profile has balancers.',
  }) : null
  const hasLeastPing = context.profile && profileHasLeastPingBalancer(context.profile)
  const observatoryDisabledReason = !hasLeastPing && observatory === undefined ? t('coreEditor.balancer.observatoryRequiresLeastPing', {
    defaultValue: 'Observatory needs at least one balancer with the leastPing strategy. Use Burst observatory until then.',
  }) : null
  return {
    requiresObservationSource, observatoryDisabledReason,
    observatorySwitchDisabledReason: observatoryDisabledReason ?? (observatory !== undefined && burstObservatory === undefined ? requiredReason : null),
    burstObservatorySwitchDisabledReason: burstObservatory !== undefined && observatory === undefined ? requiredReason : null,
  }
}

function setObservationEnabled(state: ObservationState, context: ObservationContext, key: ObservationTab, checked: boolean) {
  const otherKey = key === 'observatory' ? 'burstObservatory' : 'observatory'
  if (!checked && state.observationDraft?.[otherKey] === undefined && context.balancers.length > 0) return
  const subjects = context.profile ? collectOutboundSelectors(context.profile) : []
  const value = checked ? defaultObservationFor(key, subjects) : undefined
  state.setObservationDraft(current => ({ ...(current ?? state.createDraft()), [key]: cloneJsonObject(value) }))
  if (checked) state.setObservationTab(key)
}

function defaultObservationFor(key: ObservationTab, subjects: string[]) {
  return key === 'observatory' ? defaultObservatory(subjects) : defaultBurstObservatory(subjects)
}

function changeObservationDialog(state: ObservationState, open: boolean) {
  if (open) return state.openDialog()
  state.setObservationDialogOpen(false)
  state.setObservationDraft(null)
}

function commitObservation(state: ObservationState, context: ObservationContext) {
  const { observationDraft } = state
  if (!observationDraft) return
  context.updateXrayProfile(profile => {
    const withObservatory = setTopLevelValue(profile, 'observatory', observationDraft.observatory)
    return setTopLevelValue(withObservatory, 'burstObservatory', observationDraft.burstObservatory)
  })
  changeObservationDialog(state, false)
}

function observationActions(state: ObservationState, context: ObservationContext) {
  return {
    openObservationDialog: state.openDialog,
    handleObservationDialogOpenChange: (open: boolean) => changeObservationDialog(state, open),
    commitObservationDraft: () => commitObservation(state, context),
    setEnabled: (key: ObservationTab, checked: boolean) => setObservationEnabled(state, context, key, checked),
    patchTopLevelObject: (key: ObservationTab, patch: JsonPatch) => state.setObservationDraft(current => {
      const draft = current ?? state.createDraft()
      return { ...draft, [key]: applyObservationPatch(draft[key], patch) }
    }),
    patchBurstPingConfig: (patch: JsonPatch) => state.setObservationDraft(current => applyBurstPingPatch(current ?? state.createDraft(), patch)),
  }
}

export function useXrayObservationDraft(context: ObservationContext) {
  const { t } = useTranslation()
  const state = useObservationState(context)
  const draft = state.observationDraft ?? {}
  const constraints = observationConstraints(draft, context, t)
  const { observatory: draftObservatory, burstObservatory: draftBurstObservatory } = draft
  return {
    ...observationActions(state, context), ...constraints, draftObservatory, draftBurstObservatory,
    observationEnabled: state.observationEnabled, observationDialogOpen: state.observationDialogOpen,
    draftObservationEnabled: draftObservatory !== undefined || draftBurstObservatory !== undefined,
    setObservationTab: state.setObservationTab, activeObservationTab: activeObservationTab(state.observationTab, draft),
  }
}

export type XrayObservationEditor = ReturnType<typeof useXrayObservationDraft>
