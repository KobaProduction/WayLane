import type { CoreKitValidationIssue } from '@waylane/core-kit'
import type { Issue, Profile } from '@waylane/xray-config-kit'
import type { ManagedCorePresetBinding } from './xray-adapter'
import type { WireGuardCoreDraft, WireGuardValidationIssue } from '@waylane/wireguard-config-kit'
import type { LucideIcon } from 'lucide-react'
import { BLAZE_CORE_SECTION_NAV, WG_CORE_SECTION_NAV, XRAY_CORE_SECTION_NAV } from './core-section-nav'
import {
  createNewXrayProfile, importRawToProfile, profileToPersistedConfig, validateProfileForPersist,
} from './xray-adapter'
import {
  createNewWireGuardDraft, draftToPersistedConfig, getWireGuardPersistConfig, wireGuardConfigToDraft,
} from './wireguard-adapter'

import type { CoreEditorEngineId } from '../model/core-document-identity'
export { resolveCoreEditorEngine, type CoreEditorEngineId } from '../model/core-document-identity'

export type CoreEditorJsonShape = 'object'
export type CoreEditorAdvancedMode = 'full-document' | 'guarded-document-and-fragments'
export type CoreEditorPresetMode = 'typed' | 'typed-protected' | 'not-yet-connected'

export interface CoreEditorSectionDefinition {
  readonly id: string
  readonly labelKey: string
  readonly defaultLabel: string
  readonly icon: LucideIcon
}

export interface CoreEditorAdapterCapabilities {
  readonly visualEditor: boolean
  readonly advancedMode: CoreEditorAdvancedMode
  readonly presetMode: CoreEditorPresetMode
  readonly assignments: boolean
  readonly nodeRestart: boolean
}

export interface CoreEditorAdapterIssue {
  path: string
  message: string
}

export type CoreEditorModelIssue =
  | { source: 'core-kit'; issue: CoreKitValidationIssue }
  | { source: 'xray'; issue: Issue }
  | { source: 'wireguard'; issue: WireGuardValidationIssue }

export type CoreEditorParseResult<TModel> =
  | { ok: true; model: TModel; warnings: string[]; errors: CoreEditorAdapterIssue[] }
  | { ok: false; issues: CoreEditorAdapterIssue[] }

export type CoreEditorValidationResult =
  | { status: 'valid'; document: unknown }
  | { status: 'invalid'; issues: CoreEditorModelIssue[] }
  | { status: 'backend-required'; document: unknown }

export interface CoreEditorValidationContext {
  readonly presetBindings?: readonly unknown[]
}

export type CoreEditorModelByEngine = {
  xray: Profile
  wg: WireGuardCoreDraft
  blazecore: BlazeDocument
}

/** One engine adapter supplies native model operations and the interfaces exposed by the common editor. */
export interface CoreEditorAdapter<TModel> {
  readonly engine: CoreEditorEngineId
  readonly label: string
  readonly userDocumentFormat: 'json'
  readonly nativeConfigFormat: 'json' | 'wireguard'
  readonly jsonShape: CoreEditorJsonShape
  readonly sections: readonly CoreEditorSectionDefinition[]
  readonly capabilities: CoreEditorAdapterCapabilities
  createEmpty(): TModel
  clone(model: TModel): TModel
  parseDocument(raw: unknown): CoreEditorParseResult<TModel>
  serializeDocument(model: TModel): unknown
  validateDocument(model: TModel, context?: CoreEditorValidationContext): CoreEditorValidationResult
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

const xrayAdapter: CoreEditorAdapter<Profile> = {
  engine: 'xray',
  label: 'Xray',
  userDocumentFormat: 'json',
  nativeConfigFormat: 'json',
  jsonShape: 'object',
  sections: XRAY_CORE_SECTION_NAV,
  capabilities: {
    visualEditor: true, advancedMode: 'full-document', presetMode: 'typed',
    assignments: true, nodeRestart: false,
  },
  createEmpty: createNewXrayProfile,
  clone: cloneJson,
  parseDocument(raw) {
    const parsed = importRawToProfile(raw)
    return {
      ok: true,
      model: parsed.profile,
      warnings: parsed.issues.filter(issue => issue.severity !== 'error').map(issue => issue.message),
      errors: parsed.issues.filter(issue => issue.severity === 'error')
        .map(issue => ({ path: issue.path, message: issue.message })),
    }
  },
  serializeDocument: profileToPersistedConfig,
  validateDocument(model, context) {
    const bindings = [...(context?.presetBindings as readonly ManagedCorePresetBinding[] | undefined ?? [])]
    const result = validateProfileForPersist(model, bindings)
    if (result.ok) return { status: 'valid', document: result.config }
    return {
      status: 'invalid',
      issues: [
        ...result.strictBlockers.map(issue => ({ source: 'xray' as const, issue })),
        ...result.coreKitIssues.map(issue => ({ source: 'core-kit' as const, issue })),
      ],
    }
  },
}

const wireGuardAdapter: CoreEditorAdapter<WireGuardCoreDraft> = {
  engine: 'wg',
  label: 'WireGuard / AmneziaWG',
  userDocumentFormat: 'json',
  nativeConfigFormat: 'wireguard',
  jsonShape: 'object',
  sections: WG_CORE_SECTION_NAV,
  capabilities: {
    visualEditor: true, advancedMode: 'full-document', presetMode: 'not-yet-connected',
    assignments: false, nodeRestart: true,
  },
  createEmpty: createNewWireGuardDraft,
  clone: cloneJson,
  parseDocument(raw) {
    const parsed = wireGuardConfigToDraft(raw)
    return parsed.ok
      ? { ok: true, model: parsed.draft, warnings: [], errors: [] }
      : { ok: false, issues: [{ path: '/', message: parsed.message }] }
  },
  serializeDocument: draftToPersistedConfig,
  validateDocument(model) {
    const result = getWireGuardPersistConfig(model)
    if (result.ok) return { status: 'valid', document: result.config }
    if ('draftIssues' in result) {
      return { status: 'invalid', issues: (result.draftIssues ?? []).map(issue => ({ source: 'wireguard' as const, issue })) }
    }
    return { status: 'invalid', issues: (result.kitIssues ?? []).map(issue => ({ source: 'core-kit' as const, issue })) }
  },
}

export type BlazeDocument = { version: 1 } & Record<string, unknown>

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const blazeCoreAdapter: CoreEditorAdapter<BlazeDocument> = {
  engine: 'blazecore',
  label: 'BlazeCore',
  userDocumentFormat: 'json',
  nativeConfigFormat: 'json',
  jsonShape: 'object',
  sections: BLAZE_CORE_SECTION_NAV,
  capabilities: {
    visualEditor: true, advancedMode: 'guarded-document-and-fragments',
    presetMode: 'typed-protected', assignments: true, nodeRestart: false,
  },
  createEmpty: () => ({ version: 1, inbounds: {}, outbounds: {}, routing: {} }),
  clone: cloneJson,
  parseDocument(raw) {
    if (!isObject(raw) || raw.version !== 1) {
      return { ok: false, issues: [{ path: '/version', message: 'Expected BlazeCore JSON version 1' }] }
    }
    for (const [section, items] of Object.entries(raw)) {
      if (section === 'version') continue
      if (!isObject(items) || (['inbounds', 'outbounds', 'routing', 'groups', 'chains', 'certificates'].includes(section)
        && !Object.values(items).every(isObject))) {
        return { ok: false, issues: [{ path: '/' + section, message: 'Expected named objects' }] }
      }
    }
    return { ok: true, model: cloneJson(raw as BlazeDocument), warnings: [], errors: [] }
  },
  serializeDocument: cloneJson,
  validateDocument(model) {
    return { status: 'backend-required', document: cloneJson(model) }
  },
}

export const CORE_EDITOR_ADAPTERS = {
  xray: xrayAdapter,
  wg: wireGuardAdapter,
  blazecore: blazeCoreAdapter,
}

export function getCoreEditorAdapter<K extends CoreEditorEngineId>(
  engine: K,
): CoreEditorAdapter<CoreEditorModelByEngine[K]> {
  return CORE_EDITOR_ADAPTERS[engine] as CoreEditorAdapter<CoreEditorModelByEngine[K]>
}

