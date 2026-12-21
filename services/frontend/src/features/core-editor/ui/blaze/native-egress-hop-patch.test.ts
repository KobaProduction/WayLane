import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyEgressHopPatch, nativeEgressHopChanges } from './native-egress-hop-patch'

const wgKey = (seed: number) => Buffer.alloc(32, seed).toString('base64')

test('Native egress hop patch only contains explicitly edited WireGuard parameters', () => {
  const draft = emptyEgressHopPatch()
  assert.equal(nativeEgressHopChanges('wireguard', draft), null)
  draft.endpoint = 'vpn.example.org:51821'
  draft.tunnelAddress = '10.77.0.2/32'
  draft.allowedIp = '0.0.0.0/0'
  draft.mtu = '1280'
  draft.keepalive = '0'
  assert.deepEqual(nativeEgressHopChanges('wireguard', draft), {
    endpoint: 'vpn.example.org:51821', tunnel_address: '10.77.0.2/32',
    allowed_ip: '0.0.0.0/0', mtu: 1280, keepalive: 0,
  })
  draft.preSharedKey = wgKey(7)
  assert.equal(nativeEgressHopChanges('wireguard', draft)?.pre_shared_key, wgKey(7))
  draft.clearPreSharedKey = true
  assert.equal(nativeEgressHopChanges('wireguard', draft), null)
  draft.preSharedKey = ''
  assert.equal(nativeEgressHopChanges('wireguard', draft)?.clear_pre_shared_key, true)
  draft.privateKey = 'invalid'
  assert.equal(nativeEgressHopChanges('wireguard', draft), null)
  draft.privateKey = ''
  draft.awg = true
  assert.deepEqual(nativeEgressHopChanges('wireguard', draft)?.amnezia, {
    version: '3.1', s1: 12, s2: 24, h1: 101, h2: 201, h3: 301, h4: 401,
  })
  draft.awg = false
  assert.deepEqual(nativeEgressHopChanges('wireguard', draft), { endpoint: draft.endpoint,
    tunnel_address: draft.tunnelAddress, allowed_ip: draft.allowedIp, mtu: 1280, keepalive: 0, clear_pre_shared_key: true })
})

test('Editing an AmneziaWG hop preserves non-default parameters until explicitly changed or disabled', () => {
  const saved = { version: '3.1' as const, s1: 2, s2: 17, h1: 102, h2: 202, h3: 302, h4: 402 }
  const draft = emptyEgressHopPatch(saved)
  assert.equal(draft.awg, true)
  assert.equal(nativeEgressHopChanges('wireguard', draft, saved), null)
  draft.mtu = '1300'
  assert.deepEqual(nativeEgressHopChanges('wireguard', draft, saved), { mtu: 1300 })
  draft.awg = false
  assert.deepEqual(nativeEgressHopChanges('wireguard', draft, saved), { mtu: 1300, clear_amnezia: true })
  draft.awg = true
  draft.amnezia.s1 = '36'
  assert.deepEqual(nativeEgressHopChanges('wireguard', draft, saved), { mtu: 1300, amnezia: { ...saved, s1: 36 } })
})

test('Native REALITY patch leaves unmodified credentials absent and rejects bad values', () => {
  const draft = emptyEgressHopPatch()
  draft.realitySni = 'edge.example.org'
  draft.realityUserId = 'c03fe1d1-ae8a-40c0-9207-a762f8241295'
  assert.deepEqual(nativeEgressHopChanges('reality', draft), {
    sni: 'edge.example.org', user_id: 'c03fe1d1-ae8a-40c0-9207-a762f8241295',
  })
  draft.realitySni = 'bad host'
  assert.equal(nativeEgressHopChanges('reality', draft), null)
  draft.realitySni = 'edge.example.org'
  draft.endpoint = 'https://proxy.example.org:443'
  assert.equal(nativeEgressHopChanges('reality', draft), null)
})

test('Create, insert and edit share values while keeping private patch semantics', async () => {
  const { newEgressHop } = await import('./native-egress-fields')
  const { newEgressHopFormValues, updateNewEgressHop } = await import('./native-egress-hop-patch')
  const initial = newEgressHop('wireguard', true)
  const form = newEgressHopFormValues(initial)
  assert.equal(form.awg, true)
  assert.equal(form.tunnelAddress, initial.address)
  const changed = updateNewEgressHop(initial, {
    tunnelAddress: '10.77.0.5/32', privateKey: wgKey(3), awg: false,
  })
  assert.equal(changed.address, '10.77.0.5/32')
  assert.equal(changed.privateKey, wgKey(3))
  assert.equal(changed.awg, false)
  assert.equal(initial.address, '10.77.0.2/32')
  assert.equal(initial.awg, true)
  assert.equal(newEgressHopFormValues(changed).tunnelAddress, changed.address)
})
