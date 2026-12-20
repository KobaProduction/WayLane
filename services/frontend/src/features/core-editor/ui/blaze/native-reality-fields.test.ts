import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initialNativeRealityDraft, nativeRealityRequest, validNativeRealityDraft } from './native-reality-fields'

const synthetic = (byte: number) => Buffer.alloc(32, byte).toString('base64url')
const uuid = '550e8400-e29b-41d4-a716-446655440000'

test('Native REALITY form validates and emits canonical shared private X25519 key and VLESS UUID', () => {
  const draft = initialNativeRealityDraft('new')
  draft.name = 'reality-entry'
  draft.privateKey = synthetic(3)
  draft.shortId = '0123456789abcdef'
  assert.ok(validNativeRealityDraft(draft, true))
  const managed = nativeRealityRequest(draft, true)
  assert.equal(managed.managed_users, true)
  assert.equal('vless_user_id' in managed, false)
  draft.managed = false
  draft.vlessUserId = uuid
  assert.ok(validNativeRealityDraft(draft, true))
  assert.deepEqual(nativeRealityRequest(draft, true), {
    name: 'reality-entry', bind_host: '0.0.0.0', port: 29443,
    sni: 'edge.example.org', destination: 'edge.example.org:443',
    private_key: synthetic(3), short_id: '0123456789abcdef', vless_user_id: uuid,
  })
  for (const invalid of [
    { ...draft, shortId: '012345AB' }, { ...draft, privateKey: 'REPLACE_WITH_BASE64_KEY' },
    { ...draft, sni: 'EDGE.example.org' }, { ...draft, destination: 'edge.example.org:0' },
    { ...draft, vlessUserId: 'invalid' }, { ...draft, port: '443' },
  ]) assert.equal(validNativeRealityDraft(invalid, true), false)
})

test('Existing REALITY listener edit never reconstructs protected SNI, key, destination or UUID', () => {
  const existing = { name: 'existing-real', bind_host: '10.20.30.40', port: 29443,
    target_count: 2, has_private_key: true }
  const draft = initialNativeRealityDraft(existing)
  assert.equal(draft.privateKey, '')
  assert.equal(draft.shortId, '')
  assert.equal(draft.vlessUserId, '')
  assert.equal(draft.sni, '')
  assert.equal(draft.destination, '')
  assert.ok(validNativeRealityDraft(draft, false))
  assert.deepEqual(nativeRealityRequest(draft, false), { bind_host: '10.20.30.40', port: 29443 })
})
