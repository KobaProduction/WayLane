import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { CoreResponse } from '@/shared/api/generated'
import { getCoreEditorAdapter } from '../lib/core-editor-adapters'
import { classifyCoreRefetch, coreDocumentRevision, coreServerFingerprint, loadedNumericCoreRevision } from '../lib/core-editor-session'
import { importXrayHistoryDraft, loadedXrayRevision } from './xray-editor-history'
import { numericCoreWriteFence } from '@/entities/core-config'
import { apiCoreTypeToKind } from '../lib/core-kind'

const adapter = getCoreEditorAdapter('xray')
const config = {
  log: { loglevel: 'warning' },
  inbounds: [],
  outbounds: [{ tag: 'direct', protocol: 'freedom', settings: {} }],
  future_engine_option: { keep: ['one', 'two'] },
}

function fixture(revision: number | undefined): CoreResponse {
  return {
    id: 21, name: 'Current Xray', type: 'xray', config, revision,
    created_at: '2026-01-03T00:00:00Z', exclude_inbound_tags: [], fallbacks_inbound_tags: [],
  }
}

test('existing Xray uses a positive revision from the hydrated live response, never an inferred fallback', () => {
  const live = fixture(7)
  const hydrated = coreServerFingerprint(live)
  assert.equal(loadedXrayRevision(live, hydrated), 7)
  assert.equal(loadedXrayRevision(live, null), null)
  for (const invalid of [0, -1, 0.1, '7', undefined, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const bad = { ...fixture(undefined), revision: invalid } as unknown as CoreResponse
    assert.equal(coreDocumentRevision(bad), null)
    assert.equal(loadedXrayRevision(bad, coreServerFingerprint(bad)), null)
  }
  assert.equal(loadedXrayRevision(undefined, hydrated), null)
})

test('revision-only drift does not silently rebase a dirty draft or its CAS precondition', () => {
  const live = fixture(7)
  const hydrated = coreServerFingerprint(live)
  const later = fixture(8)
  const laterFingerprint = coreServerFingerprint(later)
  assert.equal(loadedXrayRevision(later, hydrated), null)
  assert.equal(classifyCoreRefetch(hydrated, laterFingerprint, true), 'conflict')
  assert.equal(classifyCoreRefetch(hydrated, laterFingerprint, false), 'rehydrate')
  assert.deepEqual(numericCoreWriteFence(false, loadedXrayRevision(live, hydrated)), { expected_revision: 7 })
  assert.deepEqual(numericCoreWriteFence(true, 7), {})
  assert.equal(numericCoreWriteFence(false, null), null)
})

test('a mixed-version API returning archived WireGuard cannot hydrate Xray or expose its history', () => {
  const response = { ...fixture(42), type: 'wg' } as unknown as CoreResponse
  const fingerprint = coreServerFingerprint(response)
  assert.equal(apiCoreTypeToKind(response.type), null)
  assert.equal(loadedXrayRevision(response, fingerprint), null)
  const later = { ...response, revision: 43 }
  assert.equal(loadedNumericCoreRevision(response, coreServerFingerprint(later)), null)
})

test('unsupported saved backend types are not interpreted as Xray', () => {
  assert.equal(apiCoreTypeToKind('mtproto'), null)
  assert.equal(apiCoreTypeToKind('singbox'), null)
  assert.equal(apiCoreTypeToKind(null), 'xray')
})

test('history opens content and metadata as an unsaved draft, not as the live base or an apply', () => {
  const fromArchive = { name: 'Archived Xray', config, revision: 3, exclude_inbound_tags: ['excluded'], fallbacks_inbound_tags: ['fallback'] }
  const staged = importXrayHistoryDraft(fromArchive)!
  assert.ok(staged)
  assert.equal(staged.coreName, fromArchive.name)
  assert.equal(staged.dirty, true)
  assert.deepEqual(staged.excludeInboundTags, fromArchive.exclude_inbound_tags)
  assert.deepEqual(staged.fallbacksInboundTags, fromArchive.fallbacks_inbound_tags)
  assert.notStrictEqual(staged.excludeInboundTags, fromArchive.exclude_inbound_tags)
  const exported = adapter.serializeDocument(staged.xrayProfile) as Record<string, unknown>
  assert.deepEqual(exported.future_engine_option, config.future_engine_option)
  for (const omitted of ['revision', 'coreId', 'serverHydratedFingerprint', 'persistedSnapshot', 'xrayBaseline', 'restartNodes']) {
    assert.equal(Object.prototype.hasOwnProperty.call(staged, omitted), false)
  }
})

test('invalid archive payloads cannot replace the existing local document', () => {
  const base = { name: 'Archived Xray', config, exclude_inbound_tags: [], fallbacks_inbound_tags: [] }
  for (const invalid of [null, [], { ...base, name: '' }, { ...base, config: [] }, { ...base, exclude_inbound_tags: undefined },
    { ...base, fallbacks_inbound_tags: [7] }]) {
    assert.equal(importXrayHistoryDraft(invalid), null)
  }
})

test('frontend explicitly saves with live CAS, never calls history restore or enables restart for Xray', () => {
  const state = readFileSync('src/features/core-editor/model/use-xray-editor-document.ts', 'utf8')
  const view = readFileSync('src/features/core-editor/ui/xray/xray-editor-adapter.tsx', 'utf8')
  assert.match(state, /numericCoreWriteFence\(ctx\.query\.isNew, ctx\.revision\)/)
  assert.match(state, /restart_nodes: false/)
  assert.match(state, /useCoreEditorStore\.setState\(archived\)/)
  assert.match(state, /isRevisionConflict\(error\)/)
  assert.equal(state.includes('/restore'), false)
  assert.ok(!view.includes('showRestart'))
  const workspace = readFileSync('src/features/core-editor/ui/shell/core-editor-workspace.tsx', 'utf8')
  assert.match(view, /assignments: canReadAssignments \? <XrayAssignmentWorkspace/)
  assert.match(workspace, /hidden=\{!active\}/)
})
