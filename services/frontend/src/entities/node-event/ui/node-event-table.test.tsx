import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { eventCategory, matchesEventCategory, previewNodeEvents, nodeEventPage, eventCoreName, type NodeControlEvent } from './node-event-table'

const ev = (kind: string, generation: number | null, status: string | null, suffix: string): NodeControlEvent => ({
  event_uuid: suffix, timestamp: '2026-12-05T20:00:00Z', kind, generation, status,
  core_id: kind === 'xray_result' ? 'xray/default' : null,
})
test('preview removes routine connection noise and duplicate reported results but keeps history intact', () => {
  const events = [
    ev('connected', null, 'connected', '1'),
    ev('xray_result', 20, 'running', '2'),
    ev('disconnected', null, 'disconnected', '3'),
    ev('xray_result', 20, 'running', '4'),
    ev('xray_result', 20, 'error', '5'),
    ev('xray_result', 19, 'running', '6'),
    ev('node_error', null, 'error', '7'),
  ]
  assert.deepEqual(previewNodeEvents(events).map(e => e.event_uuid), ['2', '5', '6', '7'])
  assert.deepEqual(events.filter(e => matchesEventCategory(e, 'all')).map(e => e.event_uuid), ['1','2','3','4','5','6','7'])
  assert.deepEqual(events.filter(e => matchesEventCategory(e, 'connection')).map(e => e.event_uuid), ['1','3'])
  assert.deepEqual(events.filter(e => matchesEventCategory(e, 'errors')).map(e => e.event_uuid), ['5','7'])
  assert.equal(eventCategory(null), 'changes')
  assert.equal(eventCoreName('blazecore/default'), 'BlazeCore')
})

test('client pagination covers the entire bounded history without silently truncating', () => {
  const events = Array.from({length: 73}, (_, i) => ev('xray_result', i, 'running', String(i)))
  const pages = Array.from({length: 3}, (_, i) => nodeEventPage(events, i, 25).rows).flat()
  assert.deepEqual(pages, events)
  assert.equal(nodeEventPage(events, 99, 25).current, 2)
  assert.equal(nodeEventPage([], 4, 25).pages, 1)
})

test('all supported locales cover known sanitized event kinds and results', () => {
  for (const lang of ['ru', 'en', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync('public/statics/locales/' + lang + '.json', 'utf8')).nodes.eventTable
    for (const kind of ['connected','disconnected','approved','revoked','desired_queued','xray_result','awg_result','blazecore_result','node_error']) assert.ok(labels.kind[kind])
    for (const status of ['running','stopped','pending','error','requires_restart','accepted','connected','disconnected']) assert.ok(labels.status[status])
    for (const cat of ['changes','all','connection','errors']) assert.ok(labels.category[cat])
  }
})
