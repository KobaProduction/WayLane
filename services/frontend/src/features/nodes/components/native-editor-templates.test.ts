import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NATIVE_TEMPLATE_TYPES, appendNativeTemplate, nativeTemplateEntries } from './native-editor-templates'

test('native templates cover Reality, QUIC, WireGuard, AmneziaWG and route groups', () => {
  for (const kind of NATIVE_TEMPLATE_TYPES) {
    const entries = nativeTemplateEntries(kind, [])
    assert.ok(entries.length > 0 && entries.length <= 3, kind)
    assert.ok(entries.every(entry => typeof entry === 'object' && entry !== null), kind)
    assert.ok(JSON.stringify(entries).includes('REPLACE_') || JSON.stringify(entries).includes('example.org'), kind)
    assert.ok(entries.every(entry => !Object.keys(entry).some(field => ['path', 'global_settings', 'device_name'].includes(field))), kind)
  }
  assert.equal(NATIVE_TEMPLATE_TYPES.length, 10)
})

test('native templates keep all created identifiers distinct and preserve existing entries', () => {
  const prior = [{ name: 'wg-listener' }]
  const first = appendNativeTemplate(prior, 'wireguard-server')
  assert.ok(first)
  assert.deepEqual(first[0], prior[0])
  assert.equal(first[1]?.name, 'wg-listener-2')
  const second = appendNativeTemplate(first, 'wireguard-server')
  assert.ok(second)
  assert.equal(second[2]?.name, 'wg-listener-3')
  const group = appendNativeTemplate(second, 'round-robin')
  assert.ok(group)
  assert.equal(group[3]?.client_group, 'route-pool')
  const quic = appendNativeTemplate(group, 'hysteria2-server')
  assert.ok(quic)
  const names = quic.map(entry => entry.name ?? entry.pem ?? entry.client_group)
  assert.equal(new Set(names).size, names.length)
})

test('template insertion rejects the 32-entry limit without truncating existing config', () => {
  const existing = Array.from({ length: 30 }, (_, index) => ({ name: 'existing-' + index }))
  assert.equal(appendNativeTemplate(existing, 'hysteria2-server'), null)
  assert.equal(existing.length, 30)
  const accepted = appendNativeTemplate(existing, 'amneziawg-client')
  assert.equal(accepted?.length, 31)
})

test('packet and proxy templates select native protocol shapes', () => {
  const awg = JSON.stringify(nativeTemplateEntries('amneziawg-server', []))
  assert.ok(awg.includes('"type":"wireguard"') && awg.includes('"traffic":"raw_ip"'))
  assert.ok(awg.includes('"version":"3.1"'))
  const routes = nativeTemplateEntries('url-test', [])
  assert.equal(routes[0]?.type, 'url-test')
  assert.ok(Array.isArray(routes[0]?.client_chains))
  const reality = JSON.stringify(nativeTemplateEntries('reality-server', []))
  assert.ok(reality.includes('reality_targets'))
})
