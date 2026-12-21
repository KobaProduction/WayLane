import type { Profile } from '@waylane/xray-config-kit'
import { create, type StateCreator } from 'zustand'
import type { CoreResponse } from '@/shared/api/generated'
import { apiCoreTypeToKind } from '../lib/core-kind'
import { coreServerFingerprint } from '../lib/core-editor-session'
import { getCoreEditorAdapter } from '../lib/core-editor-adapters'

const xrayAdapter = getCoreEditorAdapter('xray')

import type { XrayCoreSection } from './core-editor-sections'
export type { XrayCoreSection } from './core-editor-sections'

function cloneProfile(p: Profile): Profile {
  return xrayAdapter.clone(p)
}

export interface PersistedSnapshot {
  coreName: string
  fallbacksInboundTags: string[]
  excludeInboundTags: string[]
  xrayProfile: Profile | null
  activeSection: XrayCoreSection
  xrayImportWarnings: string[]
  /** Fingerprint of the editable server document used to hydrate this draft. */
  serverHydratedFingerprint: string | null
}

function captureSnapshot(s: CoreEditorStoreState): PersistedSnapshot {
  return {
    coreName: s.coreName,
    fallbacksInboundTags: [...s.fallbacksInboundTags],
    excludeInboundTags: [...s.excludeInboundTags],
    xrayProfile: s.xrayProfile ? cloneProfile(s.xrayProfile) : null,
    activeSection: s.activeSection,
    xrayImportWarnings: [...s.xrayImportWarnings],
    serverHydratedFingerprint: s.serverHydratedFingerprint,
  }
}

/** Legacy snapshots used `overview`; map to current sections. */
function normalizePersistedActiveSection(snapshot: PersistedSnapshot): XrayCoreSection {
  if ((snapshot.activeSection as string) === 'overview') return 'bindings'
  return snapshot.activeSection
}

function applyPersistedSnapshot(snapshot: PersistedSnapshot): Partial<CoreEditorStoreState> {
  if (!snapshot.xrayProfile) return {}
  return {
    ...cleanDocumentFlags(),
    ...xrayDraftFields(cloneProfile(snapshot.xrayProfile)),
    coreName: snapshot.coreName,
    fallbacksInboundTags: [...snapshot.fallbacksInboundTags],
    excludeInboundTags: [...snapshot.excludeInboundTags],
    activeSection: normalizePersistedActiveSection(snapshot),
    xrayImportWarnings: [...snapshot.xrayImportWarnings],
    serverHydratedFingerprint: snapshot.serverHydratedFingerprint ?? null,
  }
}

export interface CoreEditorStoreState {
  hydrated: boolean
  isNew: boolean
  coreId: number | null
  coreName: string
  fallbacksInboundTags: string[]
  excludeInboundTags: string[]
  xrayProfile: Profile | null
  xrayBaseline: Profile | null
  activeSection: XrayCoreSection
  dirty: boolean
  xrayImportWarnings: string[]
  /** Fingerprint of the last editable server document used for this draft. */
  serverHydratedFingerprint: string | null
  persistedSnapshot: PersistedSnapshot | null

  initFromCore: (core: CoreResponse, options?: { preserveNavigation?: boolean }) => void
  initNew: (name?: string) => void
  reset: () => void
  setCoreName: (name: string) => void
  setActiveSection: (s: XrayCoreSection) => void
  setFallbacksInboundTags: (tags: string[]) => void
  setExcludeInboundTags: (tags: string[]) => void
  setXrayProfile: (p: Profile) => void
  updateXrayProfile: (updater: (p: Profile) => Profile) => void
  markClean: () => void
  discardDraft: () => void
}

const DEFAULT_SECTION: XrayCoreSection = 'inbounds'

type EditorStateCreator = StateCreator<CoreEditorStoreState>
type SetEditor = Parameters<EditorStateCreator>[0]
type GetEditor = Parameters<EditorStateCreator>[1]
type CoreNavigation = Pick<CoreEditorStoreState, 'activeSection'>
type DraftFields = Pick<CoreEditorStoreState, 'xrayProfile' | 'xrayBaseline'>

function cleanDocumentFlags() {
  return { dirty: false }
}

function emptyDraftFields(): DraftFields {
  return { xrayProfile: null, xrayBaseline: null }
}

function xrayDraftFields(profile: Profile): DraftFields {
  return { ...emptyDraftFields(), xrayProfile: profile, xrayBaseline: cloneProfile(profile) }
}

function emptyCoreEditorFields() {
  return {
    ...emptyDraftFields(),
    ...cleanDocumentFlags(),
    hydrated: false, isNew: false, coreId: null, coreName: '',
    activeSection: DEFAULT_SECTION,
    fallbacksInboundTags: [], excludeInboundTags: [], xrayImportWarnings: [],
    serverHydratedFingerprint: null, persistedSnapshot: null,
  }
}

function navigationForHydration(core: CoreResponse, previous: CoreEditorStoreState | null): CoreNavigation {
  return { activeSection: previous?.coreId === core.id ? previous.activeSection : DEFAULT_SECTION }
}

type DocumentIssue = { path: string; message: string }

function issueLines(issues: readonly DocumentIssue[]): string[] {
  return issues.map(issue => `${issue.path}: ${issue.message}`)
}

function hydrateXrayConfig(core: CoreResponse, fallbacks: string[], excludes: string[]): Partial<CoreEditorStoreState> {
  const parsed = xrayAdapter.parseDocument(core.config)
  const profile = cloneProfile(parsed.ok ? parsed.model : xrayAdapter.createEmpty())
  return {
    ...xrayDraftFields(profile),
    fallbacksInboundTags: fallbacks, excludeInboundTags: excludes,
    xrayImportWarnings: parsed.ok ? parsed.warnings : issueLines(parsed.issues),
  }
}

function hydrateCoreEditor(core: CoreResponse, previous: CoreEditorStoreState | null): Partial<CoreEditorStoreState> {
  const fallbacks = (core.fallbacks_inbound_tags ?? []).map(String)
  const excludes = (core.exclude_inbound_tags ?? []).map(String)
  const serverHydratedFingerprint = coreServerFingerprint(core)
  const navigation = navigationForHydration(core, previous)
  const document = hydrateXrayConfig(core, fallbacks, excludes)
  return {
    ...cleanDocumentFlags(),
    ...navigation,
    ...document,
    hydrated: true, isNew: false, coreId: core.id, coreName: core.name, serverHydratedFingerprint,
  }
}

function createCoreDocumentFields(): Partial<CoreEditorStoreState> {
  const common = {
    fallbacksInboundTags: [],
    excludeInboundTags: [],
    activeSection: DEFAULT_SECTION,
    xrayImportWarnings: [],
  }
  const profile = xrayAdapter.createEmpty()
  return { ...common, ...xrayDraftFields(profile) }
}

function persistEditorSnapshot(set: SetEditor, get: GetEditor): void {
  set({ persistedSnapshot: captureSnapshot(get()) })
}

function initializeEditorFromCore(set: SetEditor, get: GetEditor): CoreEditorStoreState['initFromCore'] {
  return (core, options) => {
    if (!apiCoreTypeToKind(core.type)) return
    set(hydrateCoreEditor(core, options?.preserveNavigation === true ? get() : null))
    persistEditorSnapshot(set, get)
  }
}

function initializeNewEditor(set: SetEditor, get: GetEditor): CoreEditorStoreState['initNew'] {
  return (coreName = '') => {
    set({
      ...createCoreDocumentFields(),
      hydrated: true, isNew: true, coreId: null, coreName,
      dirty: false, serverHydratedFingerprint: null,
    })
    persistEditorSnapshot(set, get)
  }
}

function markEditorClean(set: SetEditor, get: GetEditor): void {
  const { xrayProfile } = get()
  if (xrayProfile) {
    set({ xrayBaseline: cloneProfile(xrayProfile), ...cleanDocumentFlags() })
  }
  persistEditorSnapshot(set, get)
}

function discardEditorDraft(set: SetEditor, get: GetEditor): void {
  const snapshot = get().persistedSnapshot
  if (!snapshot) return
  const partial = applyPersistedSnapshot(snapshot)
  if (Object.keys(partial).length > 0) set(partial)
}

function lifecycleActions(set: SetEditor, get: GetEditor) {
  return {
    initFromCore: initializeEditorFromCore(set, get),
    initNew: initializeNewEditor(set, get),
    reset: () => set(emptyCoreEditorFields()),
    markClean: () => markEditorClean(set, get),
    discardDraft: () => discardEditorDraft(set, get),
  }
}

function metadataActions(set: SetEditor) {
  return {
    setCoreName: (coreName: string) => set({ coreName, dirty: true }),
    setActiveSection: (activeSection: XrayCoreSection) => set({ activeSection }),
    setFallbacksInboundTags: (fallbacksInboundTags: string[]) => set({ fallbacksInboundTags, dirty: true }),
    setExcludeInboundTags: (excludeInboundTags: string[]) => set({ excludeInboundTags, dirty: true }),
  }
}

function xrayModelActions(set: SetEditor, get: GetEditor) {
  const setXrayProfile: CoreEditorStoreState['setXrayProfile'] = xrayProfile => {
    set({ xrayProfile, dirty: true })
  }
  const updateXrayProfile: CoreEditorStoreState['updateXrayProfile'] = updater => {
    const current = get().xrayProfile
    if (current) setXrayProfile(updater(cloneProfile(current)))
  }
  return { setXrayProfile, updateXrayProfile }
}

export const useCoreEditorStore = create<CoreEditorStoreState>((set, get) => ({
  ...emptyCoreEditorFields(),
  ...lifecycleActions(set, get),
  ...metadataActions(set),
  ...xrayModelActions(set, get),
}))
