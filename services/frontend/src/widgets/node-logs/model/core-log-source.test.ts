import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ServerAssignment } from '@/entities/node'
import { coreLogSources, currentLogSource } from './core-log-source'

const nodes = ['one', 'two', 'disabled'].map(node_uuid => ({
  node_uuid, display_name: node_uuid, status: node_uuid === 'disabled' ? 'revoked' : 'approved',
}))
function running(node_uuid: string, engine: ServerAssignment['engine']): ServerAssignment {
  return { node_uuid, engine, generation: 3, applied_generation: 3, action: 'deploy', runtime_status: 'running',
    reported_at: '2026-12-19T13:00:00Z', config_id: null, name: null, profile_revision: null }
}

test('the core picker lists confirmed pairs, including multiple cores on the same node', () => {
  const sources = coreLogSources(nodes, new Map([
    ['one', [running('one', 'xray'), running('one', 'blazecore')]],
    ['two', [running('two', 'blazecore'), { ...running('two', 'xray'), applied_generation: 2 }]],
    ['disabled', [running('disabled', 'xray')]],
  ]))
  assert.deepEqual(sources.map(item => item.key), ['one/xray', 'one/blazecore', 'two/blazecore'])
  assert.equal(currentLogSource(sources, 'one', 'blazecore')?.key, 'one/blazecore')
  assert.equal(currentLogSource(sources, 'two', null)?.key, 'two/blazecore')
  assert.equal(currentLogSource(sources, 'disabled', null), undefined)
  assert.equal(currentLogSource(sources, 'missing', 'xray'), undefined)
})
