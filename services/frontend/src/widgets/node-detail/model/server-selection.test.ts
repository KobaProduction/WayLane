import { expect, test } from 'bun:test'
import { matchesCoreReview, type CoreChange } from './core-change'
import type { NodeRegistration, ServerAssignment } from '@/entities/node'
import { canUpgradeXrayInPlace, requiresConfiguration, requiresReinstall, compatibleConfiguration, preferredEngine, serverAction, supportsSelection } from './server-selection'

const node = {
  capabilities: ['blazecore.private-socks.v1', 'blazecore.native-config', 'blazecore.document.v1', 'blazecore.swap.v1'],
} as NodeRegistration
const running: ServerAssignment = {
  node_uuid: 'uuid', engine: 'xray', action: 'deploy', generation: 1, applied_generation: 1, runtime_status: 'running',
  reported_at: '2026-10-12T10:00:00Z', config_id: '13', name: 'Red', profile_revision: null,
}

test('actual native document transport enables BlazeCore and incomplete nodes remain disabled', () => {
  expect(preferredEngine(node, [])).toBe('blazecore')
  expect(supportsSelection(node, 'blazecore')).toBe(true)
  expect(supportsSelection({ ...node, capabilities: node.capabilities.slice(0, 3) }, 'blazecore')).toBe(false)
  expect(preferredEngine(node, [running])).toBe('xray')
})

test('cross-engine selection requires a current stop acknowledgement before installation', () => {
  const stop = { ...running, action: 'stop', generation: 2, runtime_status: 'stopped' }
  expect(serverAction('blazecore', [running]).action).toBe('stop')
  expect(serverAction('blazecore', [stop]).action).toBe('waiting')
  expect(serverAction('blazecore', [{ ...stop, applied_generation: 2, reported_at: null }]).action).toBe('waiting')
  expect(serverAction('blazecore', [{ ...stop, applied_generation: 2 }]).action).toBe('install')
  expect(serverAction('xray', [running]).action).toBe('apply')
})

test('neither engine offers configuration before a matching running receipt', () => {
  for (const engine of ['xray', 'blazecore'] as const) {
    expect(serverAction(engine, []).action).toBe('install')
    const row = { ...running, engine }
    for (const invalid of [{ reported_at: null }, { runtime_status: 'error' }, { applied_generation: 0 }, { reported_at: 'invalid' }]) {
      expect(serverAction(engine, [{ ...row, ...invalid }]).action).toBe('waiting')
    }
    expect(serverAction(engine, [row]).action).toBe('apply')
  }
})

test('configuration compatibility follows the installed engine, including portable documents', () => {
  const numeric = { id: '42', name: 'Xray', engine: 'xray' as const }
  const saved = { id: 'a', name: 'Profile', editor_format: 'json-v1' as const, native_summary: {}, revision: 1 }
  const document = { id: saved.id, name: saved.name, engine: 'blazecore' as const, saved }
  expect(compatibleConfiguration('blazecore', numeric)).toBe(false)
  expect(compatibleConfiguration('xray', numeric)).toBe(true)
  expect(compatibleConfiguration('blazecore', document)).toBe(true)
  expect(compatibleConfiguration('blazecore', { ...document, saved: { ...saved, editor_format: 'unsupported' } })).toBe(false)
  expect(compatibleConfiguration('xray', document)).toBe(false)
  expect(compatibleConfiguration('xray', { ...document, portable: true })).toBe(true)
})

test('resuming a portable Xray configuration also compares the saved revision', () => {
  const saved = { id: 'doc', name: 'test', revision: 2, native_summary: {}, editor_format: 'json-v1' as const }
  const config = { id: saved.id, name: saved.name, engine: 'blazecore' as const, saved, portable: true }
  const row = { ...running, config_id: saved.id }
  expect(requiresConfiguration({ ...row, profile_revision: 1 }, config)).toBe(true)
  expect(requiresConfiguration({ ...row, profile_revision: 2 }, config)).toBe(false)
  const blaze = { ...row, engine: 'blazecore' as const, profile_revision: 7 }
  expect(requiresConfiguration({ ...blaze, source_config_revision: 1 }, config)).toBe(true)
  expect(requiresConfiguration({ ...blaze, source_config_revision: 2 }, config)).toBe(false)
})

test('only an unchanged disabled core can be enabled directly', () => {
  const disabled = { ...running, runtime_status: 'disabled' }
  const option = { engine: 'xray' as const, id: '13', name: 'Red' }
  expect(requiresReinstall(disabled, option)).toBe(false)
  expect(requiresReinstall(disabled, { ...option, id: '14' })).toBe(true)
  expect(requiresReinstall({ ...disabled, config_id: null })).toBe(false)
  expect(requiresReinstall({ ...disabled, reinstall_required: true }, option)).toBe(true)
  expect(requiresReinstall({ ...disabled, reinstall_required: true, config_id: null })).toBe(true)
  const saved = { id: 'doc', name: 'Blue', revision: 3, native_summary: {}, editor_format: 'json-v1' as const }
  const shared = { ...option, engine: 'blazecore' as const, id: saved.id, saved, portable: true }
  const row = { ...disabled, config_id: saved.id, profile_revision: 2, source_config_revision: 2 }
  expect(requiresReinstall(row, shared)).toBe(true)
  expect(requiresReinstall({ ...row, engine: 'blazecore', profile_revision: 3 }, shared)).toBe(true)
})

test('only an Xray version change retaining the active profile and revision can use the in-place installer', () => {
  const numeric = { engine: 'xray' as const, id: '13', name: 'Red' }
  const saved = { id: 'doc', name: 'Blue', revision: 3, native_summary: {}, editor_format: 'json-v1' as const }
  const shared = { engine: 'blazecore' as const, id: saved.id, name: saved.name, saved, portable: true }
  const assigned = { ...running, config_id: saved.id, profile_revision: 3 }
  expect(canUpgradeXrayInPlace(running, 'xray', numeric)).toBe(true)
  expect(canUpgradeXrayInPlace(assigned, 'xray', shared)).toBe(true)
  expect(canUpgradeXrayInPlace(running, 'xray', shared)).toBe(false)
  expect(canUpgradeXrayInPlace(running, 'xray', { ...numeric, id: '14' })).toBe(false)
  expect(canUpgradeXrayInPlace({ ...assigned, profile_revision: 2 }, 'xray', shared)).toBe(false)
  expect(canUpgradeXrayInPlace({ ...assigned, runtime_status: 'disabled' }, 'xray', shared)).toBe(false)
  expect(canUpgradeXrayInPlace({ ...assigned, config_id: null }, 'xray')).toBe(false)
  expect(canUpgradeXrayInPlace(assigned, 'blazecore', shared)).toBe(false)
})

test('confirmation binds the reviewed node, release and configuration to the pending action', () => {
  const request: CoreChange = {
    node, engine: 'xray', generation: 1, current: running,
    config: { id: '13', name: 'Red', engine: 'xray' },
    image: { id: 'stable', tag: 'v1', channel: 'stable', blocked: false, notice: '',
      choice: { catalog_revision: '1', release_id: 'stable', expected_digest: 'first' } },
  }
  expect(matchesCoreReview(request, { ...request })).toBe(true)
  expect(matchesCoreReview(request, { ...request, node: { ...node, node_uuid: 'another' } })).toBe(false)
  expect(matchesCoreReview(request, { ...request, config: undefined })).toBe(false)
  const replacement = { ...request.image, choice: { ...request.image.choice, expected_digest: 'second' } }
  expect(matchesCoreReview(request, { ...request, image: replacement })).toBe(false)
  const resume = { ...request, image: undefined, current: { ...running, runtime_status: 'disabled' } }
  expect(matchesCoreReview(resume, request)).toBe(false)
  expect(matchesCoreReview(resume, { ...resume })).toBe(true)
  expect(matchesCoreReview(resume, { ...resume, generation: 2 })).toBe(false)
})
