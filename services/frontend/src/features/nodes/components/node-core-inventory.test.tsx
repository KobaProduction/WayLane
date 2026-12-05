import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NODE_CORES, coreObservationStatus } from './node-core-inventory'

test('Core inventory does not imply runtime from advertised support', () => {
  assert.deepEqual(NODE_CORES.map(c => c.id), ['xray', 'blazecore', 'awg'])
  assert.equal(coreObservationStatus(true), 'loading')
  assert.equal(coreObservationStatus(true, { state: 'ready', value: { configured: false } }), 'notConfigured')
  assert.equal(coreObservationStatus(false, { state: 'ready', value: { configured: false } }), 'unsupported')
  assert.equal(coreObservationStatus(true, { state: 'error' }), 'unavailable')
  assert.equal(coreObservationStatus(true, { state: 'ready', value: { configured: true, status: 'running', generation: 2, applied_generation: 1 } }), 'pending')
  assert.equal(coreObservationStatus(true, { state: 'ready', value: { configured: true, status: 'running', generation: 2, applied_generation: 2 } }), 'reportedRunning')
  assert.equal(coreObservationStatus(true, { state: 'ready', value: { configured: true, runtime_status: 'stopped' } }), 'stopped')
})

test('node lifecycle uses accessible app confirmations instead of blocking native dialogs', () => {
  const source = readFileSync('src/features/nodes/components/node-registry-panel.tsx', 'utf8')
  assert.doesNotMatch(source, /window\.confirm\(/)
  assert.match(source, /setReleaseConfirmation\(\{ uuid, action, image, generation:/)
  assert.match(source, /expected_generation: generation/)
  assert.match(source, /open=\{releaseConfirmation !== null\}/)
  assert.match(source, /void confirmNodeLifecycle\(\)/)
})

test('workspace labels exist for each locale', () => {
  const get = (lang: string) => JSON.parse(readFileSync('public/statics/locales/' + lang + '.json', 'utf8')).nodes.workspace
  const expected = Object.keys(get('ru')).sort()
  for (const lang of ['en', 'fa', 'zh']) assert.deepEqual(Object.keys(get(lang)).sort(), expected)
})
