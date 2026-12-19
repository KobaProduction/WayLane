import { expect, test } from 'bun:test'
import type { NodeRegistration, ServerAssignment } from '@/entities/node'
import { preferredEngine, serverAction, supportsSelection } from './server-selection'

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
