import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeNodes, presenceUpdate } from './presence-events'

const one = { node_uuid: 'one', wss_fresh: true }
const two = { node_uuid: 'two', wss_fresh: true }
const offline = { ...one, wss_fresh: false }

test('a change updates only its node and reconnect replaces any missed state', () => {
  const existing = [one, two]
  assert.deepEqual(mergeNodes(existing, [offline], false), [offline, two])
  assert.deepEqual(mergeNodes([two], [one], false), existing)
  assert.deepEqual(mergeNodes(existing, [offline], true), [offline])
  assert.deepEqual(mergeNodes(existing, [], true), [])
})

test('the detail view only accepts the requested identity and boolean observations', () => {
  const event = { nodes: [{ node_uuid: 'one' }], observations: [offline] }
  assert.equal(presenceUpdate(event, 'one'), event)
  assert.throws(() => presenceUpdate(event, 'two'))
  assert.throws(() => presenceUpdate({ ...event, observations: [two] }))
  assert.throws(() => presenceUpdate({ ...event, observations: [{ ...one, wss_fresh: null }] }))
  assert.throws(() => presenceUpdate({ ...event, observations: [] }))
})
