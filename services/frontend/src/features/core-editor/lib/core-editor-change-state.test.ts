import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CoreResponse } from '@/shared/api/generated'
import { DEFAULT_XRAY_CORE_CONFIG } from '@/entities/core-config'
import { useCoreEditorStore } from '../model/core-editor-store'
import { selectCoreEditorHasActualChanges } from './core-editor-change-state'
import { coreServerFingerprint, classifyCoreRefetch, shouldBlockCoreNavigation } from './core-editor-session'

const savedCore: CoreResponse = {
  id: 1,
  name: 'Local snapshot of a saved Xray Core',
  type: 'xray',
  created_at: '2026-11-17T12:00:00Z',
  config: DEFAULT_XRAY_CORE_CONFIG,
  fallbacks_inbound_tags: [],
  exclude_inbound_tags: [],
}

function currentActualChanges(): boolean {
  return selectCoreEditorHasActualChanges(useCoreEditorStore.getState())
}

test('opening an existing Core and switching sections never invents an unsaved edit', () => {
  useCoreEditorStore.getState().reset()
  useCoreEditorStore.getState().initFromCore(savedCore)
  assert.equal(currentActualChanges(), false)
  assert.equal(useCoreEditorStore.getState().dirty, false)
  assert.equal(useCoreEditorStore.getState().monacoDirty, false)
  for (const section of ['balancers', 'routing', 'inbounds', 'bindings', 'presets'] as const) {
    useCoreEditorStore.getState().setActiveSection(section)
    assert.equal(currentActualChanges(), false, `No edits while opening ${section}`)
  }
  useCoreEditorStore.getState().initFromCore(savedCore, { preserveNavigation: true })
  assert.equal(currentActualChanges(), false, 'Refetch of the same persisted Core stays clean')
  assert.equal(useCoreEditorStore.getState().serverHydratedFingerprint, coreServerFingerprint(savedCore))
  useCoreEditorStore.getState().reset()
})

test('structural no-op marks transient dirty but does not block REALITY with a false positive', () => {
  useCoreEditorStore.getState().reset()
  useCoreEditorStore.getState().initFromCore(savedCore)
  useCoreEditorStore.getState().updateXrayProfile(profile => ({ ...profile }))
  assert.equal(useCoreEditorStore.getState().dirty, true)
  assert.equal(currentActualChanges(), false, 'Semantic no-op must not appear as actual change')
  useCoreEditorStore.getState().discardDraft()
  assert.equal(useCoreEditorStore.getState().dirty, false)
  assert.equal(currentActualChanges(), false)
  useCoreEditorStore.getState().reset()
})

test('a genuine Core change is detected and reverting the saved value restores clean state', () => {
  useCoreEditorStore.getState().reset()
  useCoreEditorStore.getState().initFromCore(savedCore)
  useCoreEditorStore.getState().setCoreName('Edited, not saved')
  assert.equal(currentActualChanges(), true)
  useCoreEditorStore.getState().setCoreName(savedCore.name)
  assert.equal(currentActualChanges(), false)
  useCoreEditorStore.getState().setMonacoJson('{"testing":"unsaved"}', { dirty: true })
  assert.equal(currentActualChanges(), true)
  useCoreEditorStore.getState().discardDraft()
  assert.equal(currentActualChanges(), false)
  useCoreEditorStore.getState().reset()
})


test('a genuine clean-state server refetch updates the snapshot without generating dirty state', () => {
  useCoreEditorStore.getState().reset()
  useCoreEditorStore.getState().initFromCore(savedCore)
  useCoreEditorStore.getState().setActiveSection('balancers')
  const remoteConfig = JSON.parse(JSON.stringify(savedCore.config)) as Record<string, unknown>
  remoteConfig.log = { loglevel: 'warning' }
  const newerSavedCore = { ...savedCore, config: remoteConfig }
  assert.equal(currentActualChanges(), false)
  useCoreEditorStore.getState().initFromCore(newerSavedCore, { preserveNavigation: true })
  assert.equal(currentActualChanges(), false)
  assert.equal(useCoreEditorStore.getState().activeSection, 'balancers')
  assert.equal(useCoreEditorStore.getState().serverHydratedFingerprint, coreServerFingerprint(newerSavedCore))
  assert.equal(useCoreEditorStore.getState().monacoDirty, false)
  useCoreEditorStore.getState().reset()
})

test('server fingerprint covers metadata and tag sets, ignores object key order but not array order', () => {
  const base = { ...savedCore, config: { a: 1, b: [1, 2] }, fallbacks_inbound_tags: ['b', 'a'] }
  const fingerprint = coreServerFingerprint(base)
  assert.equal(coreServerFingerprint({ ...base, config: { b: [1, 2], a: 1 }, fallbacks_inbound_tags: ['a', 'b'] }), fingerprint)
  for (const core of [
    { ...base, name: 'Remote rename' },
    { ...base, type: 'wg' as const },
    { ...base, exclude_inbound_tags: ['a'] },
    { ...base, fallbacks_inbound_tags: ['a'] },
    { ...base, config: { a: 1, b: [2, 1] } },
  ]) assert.notEqual(coreServerFingerprint(core), fingerprint)
})

test('dirty draft is never replaced by a remote metadata change; a clean draft can rehydrate', () => {
  useCoreEditorStore.getState().reset()
  useCoreEditorStore.getState().initFromCore(savedCore)
  const newer = { ...savedCore, name: 'Server-side rename' }
  const baseline = useCoreEditorStore.getState().serverHydratedFingerprint
  assert.equal(classifyCoreRefetch(baseline, coreServerFingerprint(savedCore), false), 'unchanged')
  assert.equal(classifyCoreRefetch(baseline, coreServerFingerprint(newer), false), 'rehydrate')
  useCoreEditorStore.getState().setCoreName('Unsaved local draft')
  assert.equal(classifyCoreRefetch(baseline, coreServerFingerprint(newer), currentActualChanges()), 'conflict')
  assert.equal(useCoreEditorStore.getState().coreName, 'Unsaved local draft')
  useCoreEditorStore.getState().discardDraft()
  assert.equal(classifyCoreRefetch(baseline, coreServerFingerprint(newer), currentActualChanges()), 'rehydrate')
  useCoreEditorStore.getState().initFromCore(newer, { preserveNavigation: true })
  assert.equal(useCoreEditorStore.getState().coreName, 'Server-side rename')
  assert.equal(currentActualChanges(), false)
  useCoreEditorStore.getState().reset()
})

test('route guard covers other routes and other documents without blocking search-only navigation', () => {
  const path = '/nodes/cores/1'
  assert.equal(shouldBlockCoreNavigation(path, '/nodes/presets', true, false), true)
  assert.equal(shouldBlockCoreNavigation(path, '/nodes/cores/2', false, true), true)
  assert.equal(shouldBlockCoreNavigation(path, path, true, false), false)
  assert.equal(shouldBlockCoreNavigation(path, '/nodes/cores', false, false), false)
})

test('unfinished filtered JSON is an actual unsaved edit and explicit discard clears it', () => {
  useCoreEditorStore.getState().reset()
  useCoreEditorStore.getState().initFromCore(savedCore)
  useCoreEditorStore.getState().setRawSectionPending(true)
  assert.equal(currentActualChanges(), true)
  useCoreEditorStore.getState().discardDraft()
  assert.equal(useCoreEditorStore.getState().rawSectionPending, false)
  assert.equal(currentActualChanges(), false)
  useCoreEditorStore.getState().reset()
})

test('new document kind changes retain the name and remain reversible; Node application is opt-in', () => {
  useCoreEditorStore.getState().reset()
  useCoreEditorStore.getState().initNew('xray')
  assert.equal(useCoreEditorStore.getState().restartNodes, false)
  useCoreEditorStore.getState().setCoreName('My draft')
  useCoreEditorStore.getState().switchKind('wg')
  assert.equal(useCoreEditorStore.getState().coreName, 'My draft')
  assert.equal(currentActualChanges(), true)
  useCoreEditorStore.getState().discardDraft()
  assert.equal(useCoreEditorStore.getState().kind, 'xray')
  useCoreEditorStore.getState().initFromCore(savedCore)
  assert.equal(useCoreEditorStore.getState().restartNodes, false)
  useCoreEditorStore.getState().reset()
})
