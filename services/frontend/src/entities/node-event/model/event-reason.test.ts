import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { eventReason, followUpKey } from './event-reason'
import type { NodeControlEvent } from './event-record'

const event: NodeControlEvent = {
  event_uuid: 'one', timestamp: '2026-12-19T22:17:00', core_id: 'blazecore/default',
  generation: 1, kind: 'blazecore_result', status: 'error',
}
const known = { ...event, event_uuid: 'two', error_code: 'blazecore_apply_failed', operation: 'deploy' }
const ok = { ...event, event_uuid: 'three', timestamp: '2026-12-19T22:18:00Z', generation: 2, status: 'running' }

test('a later report never becomes the cause of an older failure', () => {
  const view = eventReason(event, [ok, known, event])
  assert.equal(view.related, known.error_code)
  assert.equal(view.code, undefined)
  assert.equal(view.next, ok)
  assert.equal(eventReason(known, [known, ok]).code, known.error_code)
  assert.equal(eventReason(event, [known, { ...known, error_code: 'blazecore_unhealthy' }]).related, undefined)
  assert.equal(eventReason(event, [{ ...known, generation: 2 }]).related, undefined)
})

test('follow-up must be newer, on the same core and at least the same generation', () => {
  const history = [{ ...ok, generation: 0 }, { ...ok, core_id: 'xray/default' }, { ...ok, timestamp: '2026-12-19T22:15:00Z' }]
  assert.equal(eventReason(event, history).next, undefined)
  assert.equal(eventReason(event, [{ ...ok, timestamp: '2026-12-19T22:19:00Z' }, ok]).next, ok)
  assert.equal(followUpKey(ok), 'started')
  assert.equal(followUpKey({ ...ok, operation: 'sync_users' }), 'applied')
  assert.equal(followUpKey({ ...ok, status: 'stopped' }), 'stopped')
})

test('error details cover both engines in each supported language', () => {
  const labels = ['ru', 'en', 'fa', 'zh'].map(lang =>
    JSON.parse(readFileSync('public/statics/locales/' + lang + '.json', 'utf8')).nodeEventDetails)
  for (const language of labels) {
    for (const key of ['cause', 'operation']) assert.deepEqual(Object.keys(language[key]), Object.keys(labels[0][key]))
    assert.equal(Object.keys(language.cause).length, 17)
    assert.ok(language.missing && language.restartHint && language.related)
  }
})
