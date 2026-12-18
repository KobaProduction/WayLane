import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addNativeTemplate, containsUnresolvedTemplate, parsedNativeAdditions, parsedNativeReplacement, nativeReplacementExample, nativeReplacementIdentityMatches, NATIVE_REPLACEMENT_TEMPLATES } from '../../lib/blaze-native-template-append'

test('Native append uses the original WG and REALITY templates, not new protocol schemas', () => {
  const wg = addNativeTemplate([], 'wireguard-server')
  assert.ok(wg && wg.length === 1)
  assert.equal((wg[0].protocol as Record<string, unknown>)?.type, 'wireguard')
  assert.ok(containsUnresolvedTemplate(wg))
  const reality = addNativeTemplate([], 'reality-server')
  assert.ok(reality && reality.length === 1)
  assert.equal((reality[0].protocol as Record<string, unknown>)?.type, 'tls')
  const multi = addNativeTemplate([], 'hysteria2-server')
  assert.equal(multi?.length, 3)
  assert.equal(addNativeTemplate(multi!, 'wireguard-client'), null)
})

test('Native JSON input must be a small array of entries; protected markers are never sent through', () => {
  for (const invalid of ['{}', 'null', '[1]', '[]', 'not json', '[{}, {}, {}, {}]']) {
    assert.equal(parsedNativeAdditions(invalid), null, invalid)
  }
  assert.deepEqual(parsedNativeAdditions('[{"name":"new-wg"}]'), [{ name: 'new-wg' }])
  assert.equal(containsUnresolvedTemplate({ protocol: { private_key: 'REPLACE_WITH_PRIVATE_KEY' } }), true)
  assert.equal(containsUnresolvedTemplate({ client_chain: '%preset:block:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa%' }), true)
  assert.equal(containsUnresolvedTemplate({ client_chain: '%{preset:block:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa}' }), true)
  assert.equal(containsUnresolvedTemplate({ protocol: { username: 'operator', password: 'synthetic-only' } }), false)
})

test('Native replacement refuses empty or partial non-object material', () => {
  for (const invalid of ['[]', '{}', 'null', '[{"name":"entry"}]', 'not json', 'true']) {
    assert.equal(parsedNativeReplacement(invalid), null)
  }
  assert.deepEqual(parsedNativeReplacement('{"name":"node","protocol":{"type":"socks"}}'),
    { name: 'node', protocol: { type: 'socks' } })
})

test('Native replacement examples retain existing identity, never previous keys', () => {
  const entry = nativeReplacementExample('listener', 'existing-wg', 'wireguard-server')
  assert.ok(entry)
  assert.equal(entry.name, 'existing-wg')
  assert.equal(nativeReplacementIdentityMatches(entry, 'listener', 'existing-wg'), true)
  assert.ok(containsUnresolvedTemplate(entry))
  assert.equal(nativeReplacementIdentityMatches({ ...entry, name: 'another-wg' }, 'listener', 'existing-wg'), false)
  assert.deepEqual(nativeReplacementExample('listener', 'existing-wg', 'hysteria2-server'), null)
  const group = nativeReplacementExample('group', 'wg-egress-existing', 'wireguard-client')
  assert.ok(group)
  assert.equal(group.client_group, 'wg-egress-existing')
  assert.equal(nativeReplacementIdentityMatches(group, 'group', 'wg-egress-existing'), true)
  assert.equal(nativeReplacementIdentityMatches(group, 'listener', 'wg-egress-existing'), false)
  assert.equal(nativeReplacementIdentityMatches({ client_group: 'wg-egress-existing', name: 'ambiguous' }, 'group', 'wg-egress-existing'), false)
  assert.equal(NATIVE_REPLACEMENT_TEMPLATES.listener.includes('hysteria2-server'), false)
})
