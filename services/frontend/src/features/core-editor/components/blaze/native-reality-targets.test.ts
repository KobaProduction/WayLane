import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyProtectedRealityTargetDrafts, protectedRealityTargetDrafts, validRealityTargetDrafts,
} from './native-reality-targets'

const marker = (id: string) => ({ $waylane_protected: id })
const uuid = '550e8400-e29b-41d4-a716-446655440000'
const privateKey = (byte: number) => Buffer.alloc(32, byte).toString('base64url')

function projectedEntries() {
  return [{
    name: 'reality-edge',
    protocol: {
      type: 'tls',
      reality_targets: [
        { target_index: 0, fields: {
          private_key: marker('key-0'), dest: marker('dest-0'), short_ids: marker('short-0'),
          protocol: { type: 'vless', user_id: marker('uuid-0') },
        } },
        { target_index: 1, fields: {
          private_key: marker('key-1'), dest: marker('dest-1'),
          short_ids: [marker('short-1a'), marker('short-1b')],
          protocol: { type: 'vless', user_id: marker('uuid-1') },
          vision: true, max_time_diff: 60000,
        } },
      ],
    },
  }]
}

test('protected REALITY target drafts expose only stable indexes and existing field shapes', () => {
  const entries = projectedEntries()
  const drafts = protectedRealityTargetDrafts(entries, 'reality-edge')
  assert.deepEqual(drafts, [
    { targetIndex: 0, privateKey: '', destination: '', hasDestination: true, shortIds: [''], vlessUserId: '' },
    { targetIndex: 1, privateKey: '', destination: '', hasDestination: true, shortIds: ['', ''], vlessUserId: '',
      vision: true, maxTimeDiff: '60000' },
  ])
  assert.equal(JSON.stringify(drafts).includes('key-0'), false)
  assert.equal(JSON.stringify(drafts).includes('dest-1'), false)
  assert.equal(protectedRealityTargetDrafts(entries, 'missing'), null)
})

test('target updates replace only supplied write-only fields and preserve every other marker', () => {
  const entries = projectedEntries()
  const drafts = protectedRealityTargetDrafts(entries, 'reality-edge')!
  drafts[1] = {
    ...drafts[1], privateKey: privateKey(9), destination: 'fallback.example.org:8443',
    shortIds: ['beef', ''], vlessUserId: uuid, vision: false, maxTimeDiff: '0',
  }
  assert.equal(validRealityTargetDrafts(drafts), true)
  const updated = applyProtectedRealityTargetDrafts(entries, 'reality-edge', drafts)!
  const targets = updated[0].protocol as { reality_targets: Array<{ fields: Record<string, unknown> }> }
  const first = targets.reality_targets[0].fields
  const second = targets.reality_targets[1].fields
  assert.deepEqual(first.private_key, marker('key-0'))
  assert.deepEqual(first.dest, marker('dest-0'))
  assert.deepEqual(first.short_ids, marker('short-0'))
  assert.deepEqual(second.private_key, privateKey(9))
  assert.equal(second.dest, 'fallback.example.org:8443')
  assert.deepEqual(second.short_ids, ['beef', marker('short-1b')])
  assert.deepEqual(second.protocol, { type: 'vless', user_id: uuid })
  assert.equal(second.vision, false)
  assert.equal(second.max_time_diff, 0)
  assert.deepEqual(entries, projectedEntries())
})

test('REALITY visual fields reopen the same staged document as Advanced JSON without losing earlier edits', () => {
  const projection = projectedEntries()
  const firstDraft = protectedRealityTargetDrafts(projection, 'reality-edge')!
  firstDraft[1] = {
    ...firstDraft[1], privateKey: privateKey(9), destination: 'fallback.example.org:8443',
    shortIds: ['beef', ''], vlessUserId: uuid, vision: false, maxTimeDiff: '0',
  }
  const staged = applyProtectedRealityTargetDrafts(projection, 'reality-edge', firstDraft)!
  const reopened = protectedRealityTargetDrafts(staged, 'reality-edge')!
  assert.equal(reopened[1].privateKey, privateKey(9))
  assert.equal(reopened[1].destination, 'fallback.example.org:8443')
  assert.deepEqual(reopened[1].shortIds, ['beef', ''])
  assert.equal(reopened[1].vlessUserId, uuid)
  const updated = applyProtectedRealityTargetDrafts(staged, 'reality-edge', [
    { ...reopened[0], shortIds: ['aabb'] }, reopened[1],
  ])!
  assert.equal((updated[0].protocol as { reality_targets: Array<{ fields: Record<string, unknown> }> })
    .reality_targets[0].fields.short_ids, 'aabb')
  assert.equal((updated[0].protocol as { reality_targets: Array<{ fields: Record<string, unknown> }> })
    .reality_targets[1].fields.private_key, privateKey(9))
  assert.deepEqual(projection, projectedEntries(), 'original protected markers remain untouched')
})

test('target draft validation follows the write-only Backend contract', () => {
  const baseline = protectedRealityTargetDrafts(projectedEntries(), 'reality-edge')!
  assert.equal(validRealityTargetDrafts(baseline), true)
  assert.equal(validRealityTargetDrafts([{ ...baseline[0], privateKey: 'not-a-key' }]), false)
  assert.equal(validRealityTargetDrafts([{ ...baseline[0], destination: 'https://bad.example.org:443' }]), false)
  assert.equal(validRealityTargetDrafts([{ ...baseline[0], shortIds: ['badodd'] }]), false)
  assert.equal(validRealityTargetDrafts([{ ...baseline[0], vlessUserId: 'not-a-uuid' }]), false)
  assert.equal(validRealityTargetDrafts([{ ...baseline[1], maxTimeDiff: '86400001' }]), false)
  assert.equal(applyProtectedRealityTargetDrafts(projectedEntries(), 'reality-edge', [
    { ...baseline[0], privateKey: 'not-a-key' },
    baseline[1],
  ]), null)
})

test('targets without explicit Short IDs remain editable without adding a field', () => {
  const entries = projectedEntries()
  const fields = entries[0].protocol.reality_targets[0].fields as Record<string, unknown>
  delete fields.short_ids
  const drafts = protectedRealityTargetDrafts(entries, 'reality-edge')!
  assert.deepEqual(drafts[0].shortIds, [])
  const unchanged = applyProtectedRealityTargetDrafts(entries, 'reality-edge', drafts)!
  const targetFields = (unchanged[0].protocol as { reality_targets: Array<{ fields: Record<string, unknown> }> })
    .reality_targets[0].fields
  assert.equal(Object.prototype.hasOwnProperty.call(targetFields, 'short_ids'), false)
  drafts[0] = { ...drafts[0], shortIds: ['beef'] }
  assert.equal(applyProtectedRealityTargetDrafts(entries, 'reality-edge', drafts), null)
})

test('targets without an explicit fallback destination remain editable without adding a field', () => {
  const entries = projectedEntries()
  const fields = entries[0].protocol.reality_targets[0].fields as Record<string, unknown>
  delete fields.dest
  const drafts = protectedRealityTargetDrafts(entries, 'reality-edge')!
  assert.equal(drafts[0].hasDestination, false)
  const unchanged = applyProtectedRealityTargetDrafts(entries, 'reality-edge', drafts)!
  const targetFields = (unchanged[0].protocol as { reality_targets: Array<{ fields: Record<string, unknown> }> })
    .reality_targets[0].fields
  assert.equal(Object.prototype.hasOwnProperty.call(targetFields, 'dest'), false)
  drafts[0] = { ...drafts[0], destination: 'fallback.example.org:443' }
  assert.equal(applyProtectedRealityTargetDrafts(entries, 'reality-edge', drafts), null)
})

test('target projection rejects reordering, non-VLESS targets and malformed protected arrays', () => {
  const reordered = projectedEntries()
  reordered[0].protocol.reality_targets.reverse()
  assert.equal(protectedRealityTargetDrafts(reordered, 'reality-edge'), null)

  const nonVless = projectedEntries()
  nonVless[0].protocol.reality_targets[1].fields.protocol.type = 'trojan'
  assert.equal(protectedRealityTargetDrafts(nonVless, 'reality-edge'), null)

  const malformed = projectedEntries()
  malformed[0].protocol.reality_targets[1].fields.short_ids = []
  assert.equal(protectedRealityTargetDrafts(malformed, 'reality-edge'), null)
})

test('target updates cannot resize or reorder the projected target and short-ID arrays', () => {
  const entries = projectedEntries()
  const drafts = protectedRealityTargetDrafts(entries, 'reality-edge')!
  drafts[1] = { ...drafts[1], shortIds: ['beef'] }
  assert.equal(applyProtectedRealityTargetDrafts(entries, 'reality-edge', drafts), null)

  const reordered = protectedRealityTargetDrafts(entries, 'reality-edge')!.reverse()
  assert.equal(applyProtectedRealityTargetDrafts(entries, 'reality-edge', reordered), null)
})

test('REALITY target form stages the existing guarded projection without a second Save endpoint', () => {
  const editor = readFileSync('src/features/core-editor/components/blaze/reality-target-editor.tsx', 'utf8')
  const inbounds = readFileSync('src/features/core-editor/components/blaze/blazecore-inbounds-section.tsx', 'utf8')
  assert.ok(editor.includes('/protected-json'))
  assert.ok(editor.includes('onProtectedDraftChange(JSON.stringify(entries, null, 2))'))
  assert.ok(editor.includes('protectedSnapshot'))
  assert.ok(!editor.includes("method: 'PUT'"))
  assert.ok(editor.includes('applyProtectedRealityTargetDrafts'))
  assert.ok(!editor.includes('sni_hostname'))
  assert.ok(!editor.includes('reality_targets'))
  assert.ok(inbounds.includes("kind: 'reality-targets'"))
  assert.ok(inbounds.includes('BlazeCoreRealityTargetsDialog'))
})

