import type { CoreKind } from '@waylane/core-kit'
import type { Profile } from '@waylane/xray-config-kit'
import type { WireGuardCoreDraft } from '@waylane/wireguard-config-kit'
import { create, type StateCreator } from 'zustand'
import type { CoreResponse } from '@/shared/api/generated'
import { apiCoreTypeToKind } from '../lib/core-kind'
import { coreServerFingerprint } from '../lib/core-editor-session'
import { getCoreEditorAdapter } from '../lib/core-editor-adapters'
import { applyAmneziaPreset } from '@/entities/core-config'

const xrayAdapter = getCoreEditorAdapter('xray')
const wireGuardAdapter = getCoreEditorAdapter('wg')

import type { WgCoreSection, XrayCoreSection } from './core-editor-sections'
export type { WgCoreSection, XrayCoreSection } from './core-editor-sections'

function cloneProfile(p: Profile): Profile {
  return xrayAdapter.clone(p)
}

function cloneWg(d: WireGuardCoreDraft): WireGuardCoreDraft {
  return wireGuardAdapter.clone(d)
}

export interface PersistedSnapshot {
  kind: CoreKind
  coreName: string
  fallbacksInboundTags: string[]
  excludeInboundTags: string[]
  xrayProfile: Profile | null
  wgDraft: WireGuardCoreDraft | null
  activeSection: XrayCoreSection | WgCoreSection
  monacoJson: string
  xrayImportWarnings: string[]
  /** Fingerprint of the editable server document used to hydrate this draft. */
  serverHydratedFingerprint: string | null
}

function captureSnapshot(s: CoreEditorStoreState): PersistedSnapshot {
  return {
    kind: s.kind,
    coreName: s.coreName,
    fallbacksInboundTags: [...s.fallbacksInboundTags],
    excludeInboundTags: [...s.excludeInboundTags],
    xrayProfile: s.xrayProfile ? cloneProfile(s.xrayProfile) : null,
    wgDraft: s.wgDraft ? cloneWg(s.wgDraft) : null,
    activeSection: s.activeSection,
    monacoJson: s.monacoJson,
    xrayImportWarnings: [...s.xrayImportWarnings],
    serverHydratedFingerprint: s.serverHydratedFingerprint,
  }
}

/** Legacy snapshots used `overview`; map to current sections. */
function normalizePersistedActiveSection(snapshot: PersistedSnapshot): XrayCoreSection | WgCoreSection {
  const s = snapshot.activeSection as string
  if (snapshot.kind === 'wg' && (s === 'overview' || s === 'interface')) return 'inbounds'
  if (snapshot.kind === 'xray' && s === 'overview') return 'bindings'
  return snapshot.activeSection
}

function snapshotDocument(snapshot: PersistedSnapshot): Partial<CoreEditorStoreState> | null {
  if (snapshot.kind === 'wg' && snapshot.wgDraft) return wireguardDraftFields(cloneWg(snapshot.wgDraft))
  if (snapshot.kind === 'xray' && snapshot.xrayProfile) return xrayDraftFields(cloneProfile(snapshot.xrayProfile))
  return null
}

function applyPersistedSnapshot(snapshot: PersistedSnapshot): Partial<CoreEditorStoreState> {
  const document = snapshotDocument(snapshot)
  if (!document) return {}
  return {
    ...cleanDocumentFlags(),
    ...document,
    kind: snapshot.kind,
    coreName: snapshot.coreName,
    fallbacksInboundTags: [...snapshot.fallbacksInboundTags],
    excludeInboundTags: [...snapshot.excludeInboundTags],
    activeSection: normalizePersistedActiveSection(snapshot),
    monacoJson: snapshot.monacoJson,
    xrayImportWarnings: [...snapshot.xrayImportWarnings],
    serverHydratedFingerprint: snapshot.serverHydratedFingerprint ?? null,
  }
}

export interface CoreEditorStoreState {
  hydrated: boolean
  isNew: boolean
  coreId: number | null
  coreName: string
  kind: CoreKind
  restartNodes: boolean
  fallbacksInboundTags: string[]
  excludeInboundTags: string[]
  xrayProfile: Profile | null
  xrayBaseline: Profile | null
  wgDraft: WireGuardCoreDraft | null
  wgBaseline: WireGuardCoreDraft | null
  activeSection: XrayCoreSection | WgCoreSection
  dirty: boolean
  monacoJson: string
  monacoDirty: boolean
  rawSectionPending: boolean
  xrayImportWarnings: string[]
  /** Fingerprint of the last editable server document used for this draft. */
  serverHydratedFingerprint: string | null
  persistedSnapshot: PersistedSnapshot | null

  initFromCore: (core: CoreResponse, options?: { preserveNavigation?: boolean }) => void
  initNew: (kind: CoreKind, name?: string) => void
  reset: () => void
  setCoreName: (name: string) => void
  setActiveSection: (s: XrayCoreSection | WgCoreSection) => void
  setRestartNodes: (v: boolean) => void
  setFallbacksInboundTags: (tags: string[]) => void
  setExcludeInboundTags: (tags: string[]) => void
  setXrayProfile: (p: Profile) => void
  updateXrayProfile: (updater: (p: Profile) => Profile) => void
  setWgDraft: (d: WireGuardCoreDraft) => void
  updateWgDraft: (updater: (d: WireGuardCoreDraft) => WireGuardCoreDraft) => void
  markClean: () => void
  discardDraft: () => void
  switchKind: (nextKind: CoreKind) => void
  setMonacoJson: (json: string, opts?: { dirty?: boolean }) => void
  setRawSectionPending: (pending: boolean) => void
  syncMonacoFromDraft: () => void
  applyMonacoJson: () => { ok: true } | { ok: false; error: string }
}

const defaultSection = (_kind: CoreKind): XrayCoreSection | WgCoreSection => 'inbounds'

type EditorStateCreator = StateCreator<CoreEditorStoreState>
type SetEditor = Parameters<EditorStateCreator>[0]
type GetEditor = Parameters<EditorStateCreator>[1]
type CoreNavigation = Pick<CoreEditorStoreState, 'activeSection' | 'restartNodes'>
type DraftFields = Pick<CoreEditorStoreState, 'xrayProfile' | 'xrayBaseline' | 'wgDraft' | 'wgBaseline'>

function cleanDocumentFlags() {
  return { dirty: false, monacoDirty: false, rawSectionPending: false }
}

function emptyDraftFields(): DraftFields {
  return { xrayProfile: null, xrayBaseline: null, wgDraft: null, wgBaseline: null }
}

function xrayDraftFields(profile: Profile): DraftFields {
  return { ...emptyDraftFields(), xrayProfile: profile, xrayBaseline: cloneProfile(profile) }
}

function wireguardDraftFields(draft: WireGuardCoreDraft): DraftFields {
  return { ...emptyDraftFields(), wgDraft: draft, wgBaseline: cloneWg(draft) }
}

function emptyCoreEditorFields() {
  return {
    ...emptyDraftFields(),
    ...cleanDocumentFlags(),
    hydrated: false, isNew: false, coreId: null, coreName: '', kind: 'xray' as const,
    restartNodes: false, activeSection: 'inbounds' as const, monacoJson: '{}',
    fallbacksInboundTags: [], excludeInboundTags: [], xrayImportWarnings: [],
    serverHydratedFingerprint: null, persistedSnapshot: null,
  }
}

function navigationForHydration(core: CoreResponse, kind: CoreKind, previous: CoreEditorStoreState | null): CoreNavigation {
  if (previous && previous.coreId === core.id && previous.kind === kind) {
    return { activeSection: previous.activeSection, restartNodes: previous.restartNodes }
  }
  return { activeSection: defaultSection(kind), restartNodes: false }
}

function serializeWireguardDraft(draft: WireGuardCoreDraft): string {
  return JSON.stringify(wireGuardAdapter.serializeDocument(draft), null, 2)
}

function serializeXrayDraft(profile: Profile): string {
  return JSON.stringify(xrayAdapter.serializeDocument(profile), null, 2)
}

type DocumentIssue = { path: string; message: string }

function issueLines(issues: readonly DocumentIssue[]): string[] {
  return issues.map(issue => `${issue.path}: ${issue.message}`)
}

function hydrateWireguardConfig(config: unknown): Partial<CoreEditorStoreState> {
  const parsed = wireGuardAdapter.parseDocument(config)
  const draft = parsed.ok ? parsed.model : wireGuardAdapter.createEmpty()
  return {
    ...wireguardDraftFields(draft),
    fallbacksInboundTags: [], excludeInboundTags: [],
    monacoJson: parsed.ok ? serializeWireguardDraft(draft) : JSON.stringify(config, null, 2),
    xrayImportWarnings: parsed.ok ? [] : issueLines(parsed.issues),
  }
}

function hydrateXrayConfig(core: CoreResponse, fallbacks: string[], excludes: string[]): Partial<CoreEditorStoreState> {
  const parsed = xrayAdapter.parseDocument(core.config)
  const profile = cloneProfile(parsed.ok ? parsed.model : xrayAdapter.createEmpty())
  return {
    ...xrayDraftFields(profile),
    fallbacksInboundTags: fallbacks, excludeInboundTags: excludes,
    monacoJson: serializeXrayDraft(profile),
    xrayImportWarnings: parsed.ok ? parsed.warnings : issueLines(parsed.issues),
  }
}

function hydrateCoreEditor(core: CoreResponse, kind: CoreKind, previous: CoreEditorStoreState | null): Partial<CoreEditorStoreState> {
  const fallbacks = (core.fallbacks_inbound_tags ?? []).map(String)
  const excludes = (core.exclude_inbound_tags ?? []).map(String)
  const serverHydratedFingerprint = coreServerFingerprint(core)
  const navigation = navigationForHydration(core, kind, previous)
  const document = kind === 'wg' ? hydrateWireguardConfig(core.config) : hydrateXrayConfig(core, fallbacks, excludes)
  return {
    ...cleanDocumentFlags(),
    ...navigation,
    ...document,
    hydrated: true, isNew: false, coreId: core.id, coreName: core.name, kind, serverHydratedFingerprint,
  }
}

function createCoreDocumentFields(kind: CoreKind): Partial<CoreEditorStoreState> {
  const common = {
    fallbacksInboundTags: [],
    excludeInboundTags: [],
    activeSection: defaultSection(kind),
    monacoDirty: false,
    rawSectionPending: false,
    xrayImportWarnings: [],
  }
  if (kind === 'wg') {
    const draft = applyAmneziaPreset(wireGuardAdapter.createEmpty())
    return { ...common, ...wireguardDraftFields(draft), monacoJson: serializeWireguardDraft(draft) }
  }
  const profile = xrayAdapter.createEmpty()
  return { ...common, ...xrayDraftFields(profile), monacoJson: serializeXrayDraft(profile) }
}

function persistEditorSnapshot(set: SetEditor, get: GetEditor): void {
  set({ persistedSnapshot: captureSnapshot(get()) })
}

function initializeEditorFromCore(set: SetEditor, get: GetEditor): CoreEditorStoreState['initFromCore'] {
  return (core, options) => {
    const kind = apiCoreTypeToKind(core.type)
    if (!kind) return
    set(hydrateCoreEditor(core, kind, options?.preserveNavigation === true ? get() : null))
    persistEditorSnapshot(set, get)
  }
}

function initializeNewEditor(set: SetEditor, get: GetEditor): CoreEditorStoreState['initNew'] {
  return (kind, coreName = '') => {
    set({
      ...createCoreDocumentFields(kind),
      hydrated: true, isNew: true, coreId: null, coreName, kind, restartNodes: false,
      dirty: false, serverHydratedFingerprint: null,
    })
    persistEditorSnapshot(set, get)
  }
}

function markEditorClean(set: SetEditor, get: GetEditor): void {
  const { kind, xrayProfile, wgDraft } = get()
  if (kind === 'wg' && wgDraft) {
    set({ wgBaseline: cloneWg(wgDraft), ...cleanDocumentFlags() })
  } else if (kind === 'xray' && xrayProfile) {
    set({ xrayBaseline: cloneProfile(xrayProfile), ...cleanDocumentFlags() })
  }
  get().syncMonacoFromDraft()
  persistEditorSnapshot(set, get)
}

function discardEditorDraft(set: SetEditor, get: GetEditor): void {
  const snapshot = get().persistedSnapshot
  if (!snapshot) return
  const partial = applyPersistedSnapshot(snapshot)
  if (Object.keys(partial).length > 0) set(partial)
}

function switchEditorKind(set: SetEditor, get: GetEditor, nextKind: CoreKind): void {
  if (nextKind === get().kind) return
  const kind = nextKind === 'wg' ? 'wg' : 'xray'
  set({ ...createCoreDocumentFields(kind), kind, dirty: true })
}

function lifecycleActions(set: SetEditor, get: GetEditor) {
  return {
    initFromCore: initializeEditorFromCore(set, get),
    initNew: initializeNewEditor(set, get),
    reset: () => set(emptyCoreEditorFields()),
    markClean: () => markEditorClean(set, get),
    discardDraft: () => discardEditorDraft(set, get),
    switchKind: (kind: CoreKind) => switchEditorKind(set, get, kind),
  }
}

function metadataActions(set: SetEditor) {
  return {
    setCoreName: (coreName: string) => set({ coreName, dirty: true }),
    setActiveSection: (activeSection: CoreEditorStoreState['activeSection']) => set({ activeSection }),
    setRestartNodes: (restartNodes: boolean) => set({ restartNodes }),
    setFallbacksInboundTags: (fallbacksInboundTags: string[]) => set({ fallbacksInboundTags, dirty: true }),
    setExcludeInboundTags: (excludeInboundTags: string[]) => set({ excludeInboundTags, dirty: true }),
  }
}

function xrayModelActions(set: SetEditor, get: GetEditor) {
  const setXrayProfile: CoreEditorStoreState['setXrayProfile'] = xrayProfile => {
    set({ xrayProfile, dirty: true })
    get().syncMonacoFromDraft()
  }
  const updateXrayProfile: CoreEditorStoreState['updateXrayProfile'] = updater => {
    const current = get().xrayProfile
    if (current) setXrayProfile(updater(cloneProfile(current)))
  }
  return { setXrayProfile, updateXrayProfile }
}

function wireguardModelActions(set: SetEditor, get: GetEditor) {
  const setWgDraft: CoreEditorStoreState['setWgDraft'] = wgDraft => {
    set({ wgDraft, dirty: true })
    get().syncMonacoFromDraft()
  }
  const updateWgDraft: CoreEditorStoreState['updateWgDraft'] = updater => {
    const current = get().wgDraft
    if (current) setWgDraft(updater(cloneWg(current)))
  }
  return { setWgDraft, updateWgDraft }
}

function syncEditorJson(set: SetEditor, get: GetEditor): void {
  const { kind, xrayProfile, wgDraft } = get()
  try {
    if (kind === 'wg' && wgDraft) {
      set({ monacoJson: serializeWireguardDraft(wgDraft), monacoDirty: false })
    } else if (kind === 'xray' && xrayProfile) {
      set({ monacoJson: serializeXrayDraft(xrayProfile), monacoDirty: false })
    }
  } catch {
    /* keep previous monacoJson */
  }
}

type ApplyEditorJson = ReturnType<CoreEditorStoreState['applyMonacoJson']>

function invalidRawDocument(issues: readonly DocumentIssue[]): ApplyEditorJson {
  return { ok: false, error: issueLines(issues).join('; ') }
}

function applyWireguardEditorJson(set: SetEditor, parsed: unknown): ApplyEditorJson {
  const result = wireGuardAdapter.parseDocument(parsed)
  if (!result.ok) return invalidRawDocument(result.issues)
  set({ wgDraft: result.model, dirty: true, monacoDirty: false })
  return { ok: true }
}

function applyXrayEditorJson(set: SetEditor, parsed: unknown): ApplyEditorJson {
  const result = xrayAdapter.parseDocument(parsed)
  if (!result.ok) return invalidRawDocument(result.issues)
  if (result.errors.length > 0) return invalidRawDocument(result.errors)
  set({
    xrayProfile: cloneProfile(result.model),
    dirty: true,
    monacoDirty: false,
    rawSectionPending: false,
    xrayImportWarnings: result.warnings,
  })
  return { ok: true }
}

function applyEditorJson(set: SetEditor, get: GetEditor): ApplyEditorJson {
  const { kind } = get()
  let parsed: unknown
  try {
    parsed = JSON.parse(get().monacoJson)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid JSON' }
  }
  return kind === 'wg' ? applyWireguardEditorJson(set, parsed) : applyXrayEditorJson(set, parsed)
}

function rawEditorActions(set: SetEditor, get: GetEditor): Pick<CoreEditorStoreState, 'setRawSectionPending' | 'setMonacoJson' | 'syncMonacoFromDraft' | 'applyMonacoJson'> {
  return {
    setRawSectionPending: rawSectionPending => set({ rawSectionPending }),
    setMonacoJson: (monacoJson, options) => set({ monacoJson, monacoDirty: options?.dirty ?? true }),
    syncMonacoFromDraft: () => syncEditorJson(set, get),
    applyMonacoJson: () => applyEditorJson(set, get),
  }
}

export const useCoreEditorStore = create<CoreEditorStoreState>((set, get) => ({
  ...emptyCoreEditorFields(),
  ...lifecycleActions(set, get),
  ...metadataActions(set),
  ...xrayModelActions(set, get),
  ...wireguardModelActions(set, get),
  ...rawEditorActions(set, get),
}))
