import { test } from 'node:test'
import assert from 'node:assert/strict'
import { removeOutbounds, replaceOutbound } from './outbound-profile-list'
import { chainLinks } from '../../lib/xray-chains'
import { importRawToProfile } from '../../lib/xray-adapter'
import { removalBlockers } from '../../lib/xray-outbound-references'

test('renaming updates both link formats and routing, deletion checks only surviving references', () => {
  const { profile } = importRawToProfile({ outbounds: [
    { tag: 'a', protocol: 'freedom', streamSettings: { sockopt: { dialerProxy: 'b' } } },
    { tag: 'b', protocol: 'freedom', proxySettings: { tag: 'c' } },
    { tag: 'c', protocol: 'freedom' }, { tag: 'd', protocol: 'freedom' },
  ] })
  const original = profile.outbounds
  assert.ok(original)
  assert.equal(removeOutbounds(profile, [1]), profile)
  assert.equal(removeOutbounds(profile, [1, 2]), profile)
  assert.deepEqual(removeOutbounds(profile, [0, 1, 2]).outbounds, [original[3]])
  const routed = { ...profile, routing: { rules: [{ type: 'field' as const, outboundTag: 'c' }] } }
  assert.equal(removeOutbounds(routed, [0, 1, 2]), routed)
  const first = replaceOutbound(routed, 1, { ...original[1], tag: 'new-b' })
  const renamed = replaceOutbound(first, 2, { ...original[2], tag: 'new-c' })
  assert.equal(renamed.routing?.rules[0].outboundTag, 'new-c')
  assert.deepEqual(chainLinks(renamed.outbounds ?? []), [
    { source: 'a', target: 'new-b' }, { source: 'new-b', target: 'new-c', legacy: true },
  ])
})

test('balancer fallbacks follow renames and prefix selectors cannot silently lose a member', () => {
  const { profile } = importRawToProfile({ outbounds: [
    { tag: 'edge', protocol: 'freedom' }, { tag: 'other', protocol: 'freedom' },
  ] })
  const pool = { tag: 'pool', selector: ['edge'], fallbackTag: 'edge' }
  const routed = { ...profile, routing: { rules: [], balancers: [pool] } }
  const renamed = replaceOutbound(routed, 0, { tag: 'renamed', protocol: 'freedom' })
  assert.deepEqual(renamed.routing?.balancers, [{ ...pool, selector: ['renamed'], fallbackTag: 'renamed' }])
  const grouped = replaceOutbound(routed, 1, { tag: 'edge-2', protocol: 'freedom' })
  assert.equal(replaceOutbound(grouped, 0, { tag: 'new', protocol: 'freedom' }), grouped)
  assert.equal(removeOutbounds(grouped, [0]), grouped)
})

test('references inside an opaque outbound prevent renaming or deleting its target', () => {
  const { profile } = importRawToProfile({ outbounds: [
    { tag: 'target', protocol: 'freedom' },
    { tag: 'raw', protocol: 'unknown', streamSettings: { sockopt: { dialerProxy: 'target' } } },
  ] })
  assert.deepEqual(removalBlockers(profile, 0, new Set([0])), ['raw → target'])
  assert.equal(replaceOutbound(profile, 0, { tag: 'renamed', protocol: 'freedom' }), profile)
})
