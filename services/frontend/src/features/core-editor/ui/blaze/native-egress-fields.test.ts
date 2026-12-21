import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  egressHopPayload, newEgressHop, switchEgressProtocol, validEgressEndpoint,
  validEgressHop, validNativeEgressDraft,
} from './native-egress-fields'

const wgKey = (byte: number) => Buffer.alloc(32, byte).toString('base64')
const realityKey = (byte: number) => Buffer.alloc(32, byte).toString('base64url')
const userId = '550e8400-e29b-41d4-a716-446655440000'

test('Switching WireGuard variants keeps addresses, secret fields, custom obfuscation and chain position', () => {
  const wg = newEgressHop('wireguard')
  wg.endpoint = 'test.example.org:49000'
  wg.privateKey = wgKey(3)
  wg.peerPublicKey = wgKey(5)
  wg.preSharedKey = wgKey(7)
  wg.amnezia.h2 = '237'
  const awg = switchEgressProtocol(wg, 'wireguard', true)
  assert.deepEqual(awg, { ...wg, awg: true })
  assert.deepEqual(switchEgressProtocol(awg, 'wireguard', false), wg)
  const payload = egressHopPayload(awg)
  assert.ok(payload.protocol === 'wireguard')
  assert.equal(payload.amnezia?.h2, 237)
  assert.equal(egressHopPayload(switchEgressProtocol(awg, 'reality', false)).protocol, 'reality')
})

test('Native egress authoring supports ordered WG → REALITY/VLESS hops without copying private keys into lists', () => {
  const wg = newEgressHop('wireguard', true)
  wg.privateKey = wgKey(1)
  wg.peerPublicKey = wgKey(2)
  const reality = newEgressHop('reality')
  reality.realityPublicKey = realityKey(4)
  reality.realityUserId = userId
  const draft = { name: 'vpn-egress', pathName: 'edge-primary', hops: [wg, reality] }
  assert.ok(validNativeEgressDraft(draft, false))
  const payload = draft.hops.map(egressHopPayload)
  assert.equal(payload[0].protocol, 'wireguard')
  assert.equal(payload[1].protocol, 'reality')
  assert.ok('private_key' in payload[0])
  assert.ok(!('private_key' in payload[1]))
  assert.deepEqual((payload[0] as ReturnType<typeof egressHopPayload> & { amnezia: unknown }).amnezia,
    { version: '3.1', s1: 12, s2: 24, h1: 101, h2: 201, h3: 301, h4: 401 })
  assert.equal(validNativeEgressDraft({ ...draft, hops: [wg, reality, wg, reality] }, false), false)
  assert.equal(validNativeEgressDraft({ ...draft, name: '' }, false), false)
  assert.ok(validNativeEgressDraft({ ...draft, name: '' }, true))
})

test('Native WireGuard egress includes optional BlazeCore pre_shared_key in protected payload only', () => {
  const hop = newEgressHop('wireguard')
  hop.privateKey = wgKey(1)
  hop.peerPublicKey = wgKey(2)
  assert.ok(validEgressHop(hop))
  assert.ok(!('pre_shared_key' in egressHopPayload(hop)))
  hop.preSharedKey = wgKey(5)
  assert.ok(validEgressHop(hop))
  assert.equal((egressHopPayload(hop) as Record<string, unknown>).pre_shared_key, wgKey(5))
  hop.preSharedKey = 'invalid'
  assert.equal(validEgressHop(hop), false)
})

test('Native egress input rejects malformed remote endpoints and incomplete credentials', () => {
  for (const invalid of ['https://edge.example.org:443', 'example.org:0', 'example.org:65536',
    'bad host:443', 'edge.example.org', '300.1.1.1:51820', '[:::]:443']) {
    assert.equal(validEgressEndpoint(invalid), false, invalid)
  }
  assert.ok(validEgressEndpoint('vpn.example.org:51820'))
  assert.ok(validEgressEndpoint('127.0.0.1:51820'))
  assert.ok(validEgressEndpoint('[2001:db8::1]:51820'))
  const wg = newEgressHop('wireguard')
  assert.equal(validNativeEgressDraft({ name: 'wg-egress', pathName: 'path-a', hops: [wg] }, false), false)
  const reality = newEgressHop('reality')
  reality.realityPublicKey = 'REPLACE_WITH_PUBLIC_KEY'
  reality.realityUserId = userId
  assert.equal(validNativeEgressDraft({ name: 'edge', pathName: 'edge-a', hops: [reality] }, false), false)
})
