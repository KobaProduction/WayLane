import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyProtectedRealityTargetDrafts, protectedRealityTargetDrafts, validRealityTargetDrafts,
} from './native-reality-targets'

const name = 'reality-edge'
const marker = (id: string) => ({ $waylane_protected: id })
const uuid = '550e8400-e29b-41d4-a716-446655440000'
const privateKey = (byte: number) => Buffer.alloc(32, byte).toString('base64url')

function projectedDocument() {
  return {
    version: 1,
    inbounds: {
      [name]: {
        listen: marker('listen'), routing: 'default',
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
              protocol: { type: 'vless', user_id: marker('uuid-1'), unknown: { value: 'keep' } },
              vision: true, max_time_diff: 60000,
            } },
          ],
        },
      },
      'unrelated-inbound': { listen: marker('other-listen'), protocol: { type: 'socks' }, routing: 'default' },
    },
    routing: { default: { rules: ['earlier-staged-rule'], default: 'direct' } },
    outbounds: { direct: { protocol: { type: 'direct' } } },
  }
}

function targetFields(document: { inbounds: Record<string, unknown> }, index: number) {
  const inbound = document.inbounds[name] as { protocol: { reality_targets: Array<{ fields: Record<string, unknown> }> } }
  return inbound.protocol.reality_targets[index].fields
}

test('named guarded document exposes only indexes, write-only placeholders and public timing', () => {
  const document = projectedDocument()
  const drafts = protectedRealityTargetDrafts(document, name, false)
  assert.deepEqual(drafts, [
    { targetIndex: 0, privateKey: '', destination: '', hasDestination: true, shortIds: [''], vlessUserId: '' },
    { targetIndex: 1, privateKey: '', destination: '', hasDestination: true, shortIds: ['', ''], vlessUserId: '',
      vision: true, maxTimeDiff: '60000' },
  ])
  assert.equal(JSON.stringify(drafts).includes('key-0'), false)
  assert.equal(JSON.stringify(drafts).includes('dest-1'), false)
  assert.equal(protectedRealityTargetDrafts(document, 'missing'), null)
  assert.equal(protectedRealityTargetDrafts(document, 'toString'), null)
})

test('target updates only replace explicit fields in one listener and keep every other staged section', () => {
  const document = projectedDocument()
  const drafts = protectedRealityTargetDrafts(document, name)!
  drafts[1] = {
    ...drafts[1], privateKey: privateKey(9), destination: 'fallback.example.org:8443',
    shortIds: ['beef', ''], vlessUserId: uuid, vision: false, maxTimeDiff: '0',
  }
  assert.equal(validRealityTargetDrafts(drafts), true)
  const updated = applyProtectedRealityTargetDrafts(document, name, drafts)!
  assert.deepEqual(targetFields(updated, 0), targetFields(document, 0))
  const second = targetFields(updated, 1)
  assert.equal(second.private_key, privateKey(9))
  assert.equal(second.dest, 'fallback.example.org:8443')
  assert.deepEqual(second.short_ids, ['beef', marker('short-1b')])
  assert.deepEqual(second.protocol, { type: 'vless', user_id: uuid, unknown: { value: 'keep' } })
  assert.equal(second.vision, false)
  assert.equal(second.max_time_diff, 0)
  assert.deepEqual(updated.inbounds['unrelated-inbound'], document.inbounds['unrelated-inbound'])
  assert.deepEqual(updated.routing, document.routing)
  assert.deepEqual(updated.outbounds, document.outbounds)
  assert.deepEqual(Object.keys(updated.inbounds), Object.keys(document.inbounds))
  assert.deepEqual(document, projectedDocument())
})

test('local staged replacements reopen without loss, but a raw key is rejected in a fresh server snapshot', () => {
  const document = projectedDocument()
  const firstDraft = protectedRealityTargetDrafts(document, name)!
  firstDraft[1] = {
    ...firstDraft[1], privateKey: privateKey(9), destination: 'fallback.example.org:8443',
    shortIds: ['beef', ''], vlessUserId: uuid, vision: false, maxTimeDiff: '0',
  }
  const staged = applyProtectedRealityTargetDrafts(document, name, firstDraft)!
  assert.equal(protectedRealityTargetDrafts(staged, name, false), null)
  const reopened = protectedRealityTargetDrafts(staged, name)!
  assert.equal(reopened[1].privateKey, privateKey(9))
  assert.equal(reopened[1].destination, 'fallback.example.org:8443')
  assert.deepEqual(reopened[1].shortIds, ['beef', ''])
  assert.equal(reopened[1].vlessUserId, uuid)
  const updated = applyProtectedRealityTargetDrafts(staged, name, [
    { ...reopened[0], shortIds: ['aabb'] }, reopened[1],
  ])!
  assert.equal(targetFields(updated, 0).short_ids, 'aabb')
  assert.equal(targetFields(updated, 1).private_key, privateKey(9))
  assert.deepEqual(document, projectedDocument())
})

test('managed REALITY targets can change material without introducing a static UUID', () => {
  const document = projectedDocument()
  targetFields(document, 0).protocol = { type: 'vless', managed_users: true }
  const drafts = protectedRealityTargetDrafts(document, name, false)!
  assert.equal(drafts[0].managed, true)
  drafts[0].privateKey = privateKey(4)
  const edited = applyProtectedRealityTargetDrafts(document, name, drafts)!
  assert.deepEqual(targetFields(edited, 0).protocol, { type: 'vless', managed_users: true })
  drafts[0].vlessUserId = uuid
  assert.equal(applyProtectedRealityTargetDrafts(document, name, drafts), null)
})

test('target draft validation follows the write-only backend contract', () => {
  const document = projectedDocument()
  const baseline = protectedRealityTargetDrafts(document, name)!
  assert.equal(validRealityTargetDrafts(baseline), true)
  assert.equal(validRealityTargetDrafts([{ ...baseline[0], privateKey: 'not-a-key' }]), false)
  assert.equal(validRealityTargetDrafts([{ ...baseline[0], destination: 'https://bad.example.org:443' }]), false)
  assert.equal(validRealityTargetDrafts([{ ...baseline[0], shortIds: ['badodd'] }]), false)
  assert.equal(validRealityTargetDrafts([{ ...baseline[0], vlessUserId: 'not-a-uuid' }]), false)
  assert.equal(validRealityTargetDrafts([{ ...baseline[1], maxTimeDiff: '86400001' }]), false)
  assert.equal(applyProtectedRealityTargetDrafts(document, name, [
    { ...baseline[0], privateKey: 'not-a-key' }, baseline[1],
  ]), null)
})

test('existing targets do not gain absent optional fields', () => {
  const document = projectedDocument()
  delete targetFields(document, 0).short_ids
  delete targetFields(document, 0).dest
  const drafts = protectedRealityTargetDrafts(document, name)!
  assert.deepEqual(drafts[0].shortIds, [])
  assert.equal(drafts[0].hasDestination, false)
  const unchanged = applyProtectedRealityTargetDrafts(document, name, drafts)!
  const fields = targetFields(unchanged, 0)
  assert.equal(Object.prototype.hasOwnProperty.call(fields, 'short_ids'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(fields, 'dest'), false)
  assert.equal(applyProtectedRealityTargetDrafts(document, name, [{ ...drafts[0], shortIds: ['beef'] }, drafts[1]]), null)
  assert.equal(applyProtectedRealityTargetDrafts(document, name, [{ ...drafts[0], destination: 'fallback.example.org:443' }, drafts[1]]), null)
})

test('only canonical outer documents and backend-indexed VLESS fields are accepted', () => {
  const original = projectedDocument()
  const inbound = original.inbounds[name]
  for (const invalid of [[{ ...inbound, name }], { ...original, version: 2 }, { version: 1, inbounds: [inbound] }]) {
    assert.equal(protectedRealityTargetDrafts(invalid, name), null)
    assert.equal(applyProtectedRealityTargetDrafts(invalid, name, []), null)
  }
  const reordered = projectedDocument()
  reordered.inbounds[name].protocol.reality_targets.reverse()
  assert.equal(protectedRealityTargetDrafts(reordered, name), null)
  const nonVless = projectedDocument()
  nonVless.inbounds[name].protocol.reality_targets[1].fields.protocol.type = 'trojan'
  assert.equal(protectedRealityTargetDrafts(nonVless, name), null)
  const malformed = projectedDocument()
  targetFields(malformed, 1).short_ids = []
  assert.equal(protectedRealityTargetDrafts(malformed, name), null)
})

test('target edits cannot resize or reorder the projected target and short-ID arrays', () => {
  const document = projectedDocument()
  const drafts = protectedRealityTargetDrafts(document, name)!
  assert.equal(applyProtectedRealityTargetDrafts(document, name, drafts.slice(0, 1)), null)
  assert.equal(applyProtectedRealityTargetDrafts(document, name, [drafts[0], { ...drafts[1], shortIds: ['beef'] }]), null)
  assert.equal(applyProtectedRealityTargetDrafts(document, name, drafts.reverse()), null)
})

test('REALITY stages the named guarded document and refuses a changed base draft without a second Save endpoint', () => {
  const editor = readFileSync('src/features/core-editor/ui/blaze/reality-target-editor.tsx', 'utf8')
  const inbounds = readFileSync('src/features/core-editor/ui/blaze/blazecore-inbounds-section.tsx', 'utf8')
  assert.ok(editor.includes('/protected-json'))
  assert.ok(editor.includes('onProtectedDraftChange(JSON.stringify(nextDocument, null, 2))'))
  assert.ok(editor.includes('onProtectedSnapshot(result.revision, sourceText, sourceText)'))
  assert.ok(editor.includes('snapshot.sourceText !== protectedDraft'))
  assert.ok(!editor.includes("method: 'PUT'"))
  assert.ok(!editor.includes('result.entries'))
  assert.ok(!editor.includes('sni_hostname'))
  assert.ok(inbounds.includes("kind: 'reality-targets'"))
  assert.ok(inbounds.includes('BlazeCoreRealityTargetsDialog'))
})
