import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseJsonSource, previewText } from './configuration-preview'

test('read-only preview hides server markers and inline credentials without changing the draft', () => {
  const draft = { inbounds: [{ tag: 'edge', port: 443, privateKey: 'secret', shortIds: ['secret'],
    settings: { clients: [{ id: 'secret' }] }, dest: { $waylane_protected: 'opaque' } }],
    outbounds: [{ password: 'secret', pre_shared_key: 'secret' }] }
  const text = previewText(draft)
  assert.doesNotMatch(text, /secret|opaque|waylane_protected/)
  assert.equal(JSON.parse(text).inbounds[0].port, 443)
  assert.equal(draft.inbounds[0].privateKey, 'secret')
})

test('editing JSON keeps masked material at its original path and rejects moved markers', () => {
  const draft = { inbounds: { edge: { listen: '127.0.0.1:8080', password: { $waylane_protected: 'opaque' } } } }
  const text = previewText(draft)
  assert.deepEqual(parseJsonSource(text, draft), draft)
  assert.deepEqual(parseJsonSource(text.replace('8080', '8443'), draft), {
    inbounds: { edge: { ...draft.inbounds.edge, listen: '127.0.0.1:8443' } },
  })
  assert.equal(parseJsonSource(text.replace('edge', 'other'), draft), null)
  assert.equal(parseJsonSource(JSON.stringify(draft), draft), null)
  assert.equal(parseJsonSource('{', draft), null)
  assert.equal(parseJsonSource('[]', draft), null)
})

test('full source preserves literal credentials and rejects forged or moved preset references', () => {
  const draft = { private_key: { $preset: 'EU', id: 'sample', version: 1 }, password: 'inline', shortIds: ['ffee'] }
  const text = previewText(draft, true)
  assert.deepEqual(JSON.parse(text), draft)
  assert.deepEqual(parseJsonSource(text.replace('inline', '••••••'), draft, true), { ...draft, password: '••••••' })
  for (const token of ['EU', 'sample', 'private_key', '$preset']) {
    assert.equal(parseJsonSource(text.replace(token, 'other'), draft, true), null)
  }
})

test('masked WireGuard secrets follow a unique public key through reordering and deletion', () => {
  const peers = [{ publicKey: 'A', preSharedKey: 'first' }, { publicKey: 'B', preSharedKey: 'second' }]
  const original = { inbounds: [{ tag: 'wg', settings: { peers } }] }
  const input = JSON.parse(previewText(original))
  const [a, b] = input.inbounds[0].settings.peers
  function edit(next: unknown[]) {
    input.inbounds[0].settings.peers = next
    return parseJsonSource(JSON.stringify(input), original)
  }
  assert.deepEqual(edit([b, a]), { inbounds: [{ tag: 'wg', settings: { peers: [peers[1], peers[0]] } }] })
  assert.deepEqual(edit([b]), { inbounds: [{ tag: 'wg', settings: { peers: [peers[1]] } }] })
  assert.equal(edit([b, b]), null)
  assert.equal(edit([{ ...b, publicKey: 'C' }]), null)
})

test('anonymous masked rows can only round-trip unchanged without stable identities', () => {
  const original = { users: [{ login: 'A', password: 'a' }, { login: 'B', password: 'b' }] }
  const raw = previewText(original)
  const [a, b] = JSON.parse(raw).users
  assert.deepEqual(parseJsonSource(raw, original), original)
  assert.equal(parseJsonSource(JSON.stringify({ users: [b, a] }), original), null)
  assert.equal(parseJsonSource(JSON.stringify({ users: [b] }), original), null)
  const duplicates = { peers: [{ publicKey: 'A', preSharedKey: '1' }, { publicKey: 'A', preSharedKey: '2' }] }
  assert.equal(parseJsonSource(previewText(duplicates), duplicates), null)
})

test('guarded VLESS Vision edits retain the markers at their original target indices', () => {
  const marker = (id: string) => ({ $waylane_protected: id })
  const targets = [0, 1].map(index => ({
    target_index: index, fields: {
      vision: false, private_key: marker('key-' + index),
      protocol: { type: 'vless', user_id: marker('user-' + index) },
    },
  }))
  const original = { reality_targets: targets }
  const input = JSON.parse(previewText(original))
  const [a, b] = input.reality_targets
  b.fields.vision = true
  const expected = structuredClone(original)
  expected.reality_targets[1].fields.vision = true
  assert.deepEqual(parseJsonSource(JSON.stringify(input), original), expected)
  for (const changed of [[a], [b, a], [a, a], [a, { ...b, extra: 1 }], [a, { ...b, target_index: '1' }]]) {
    assert.equal(parseJsonSource(JSON.stringify({ reality_targets: changed }), original), null)
  }
})
