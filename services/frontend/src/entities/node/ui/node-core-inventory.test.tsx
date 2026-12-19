import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { coreObservationStatus } from './node-core-inventory'
import { NODE_CORES } from '../model/standalone-cores'

test('Core inventory does not imply runtime from advertised support', () => {
  assert.deepEqual(NODE_CORES.map(c => c.id), ['xray', 'blazecore'])
  assert.equal(coreObservationStatus(true), 'loading')
  assert.equal(coreObservationStatus(true, { state: 'ready', value: { configured: false } }), 'notConfigured')
  assert.equal(coreObservationStatus(false), 'unsupported')
  assert.equal(coreObservationStatus(false, { state: 'ready', value: { configured: false } }), 'unsupported')
  assert.equal(coreObservationStatus(true, { state: 'error' }), 'unavailable')
  assert.equal(coreObservationStatus(true, { state: 'ready', value: { configured: true, status: 'running', generation: 2, applied_generation: 1 } }), 'pending')
  assert.equal(coreObservationStatus(true, { state: 'ready', value: { configured: true, status: 'running', generation: 2, applied_generation: 2, reported_at: '2026-12-18T02:00:00Z' } }), 'reportedRunning')
  assert.equal(coreObservationStatus(true, { state: 'ready', value: { configured: true, runtime_status: 'stopped' } }), 'unknown')
})

test('workspace labels exist for each locale', () => {
  const get = (lang: string) => JSON.parse(readFileSync('public/statics/locales/' + lang + '.json', 'utf8')).nodes.workspace
  const expected = Object.keys(get('ru')).sort()
  for (const lang of ['en', 'fa', 'zh']) assert.deepEqual(Object.keys(get(lang)).sort(), expected)
})
