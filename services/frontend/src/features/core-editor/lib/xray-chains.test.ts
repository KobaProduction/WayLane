import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importRawToProfile, profileToPersistedConfig } from './xray-adapter'
import { editableSocketOptions, updateSocketOptions } from './xray-stream-sockopt'
import type { Outbound } from '@waylane/xray-config-kit'
import { chainLinks, chainSources, chainTargets, changeChain } from './xray-chains'

const original: Outbound[] = [
  { tag: 'a', protocol: 'socks', streamSettings: { sockopt: { dialerProxy: 'b' } } },
  { tag: 'b', protocol: 'vless', proxySettings: { tag: 'c' } },
  { tag: 'c', protocol: 'http', sendThrough: '127.0.0.1' },
  { tag: 'd', protocol: 'freedom' },
]
const link = { source: 'c', target: 'd' }

test('Self references and indirect cycles through proxy and socket settings are excluded', () => {
  assert.deepEqual(chainSources(original), ['c', 'd'])
  assert.deepEqual(chainTargets(original, 'c'), ['d'])
  for (const target of ['a', 'b', 'c', 'missing']) assert.equal(changeChain(original, { ...link, target }), original)
})

test('Editing one chain does not replace outbounds, unrelated settings or other links', () => {
  const added = changeChain(original, link)
  assert.deepEqual(chainLinks(added), [{ source: 'a', target: 'b' }, { source: 'b', target: 'c', legacy: true }, link])
  assert.equal(added[0], original[0])
  assert.deepEqual(changeChain(added, link, true), original)
  assert.equal(changeChain(added, { ...link, target: 'wrong' }, true), added)
})

test('editor persists the modern chain through import, change, export and reopen', () => {
  const input = { outbounds: [
    { protocol: 'freedom', tag: 'entry', streamSettings: { sockopt: { tcpFastOpen: true } } },
    { protocol: 'freedom', tag: 'exit' },
  ] }
  const { profile } = importRawToProfile(input)
  assert.ok(profile.outbounds)
  const edge = { source: 'entry', target: 'exit' }
  const outbounds = changeChain(profile.outbounds, edge)
  const config = profileToPersistedConfig({ ...profile, outbounds })
  const [entry] = config.outbounds as Record<string, unknown>[]
  assert.ok(!('proxySettings' in entry))
  assert.deepEqual(entry.streamSettings, { sockopt: { tcpFastOpen: true, dialerProxy: 'exit' } })
  const reopenedProfile = importRawToProfile(config).profile
  const reopened = reopenedProfile.outbounds
  assert.ok(reopened)
  assert.deepEqual(chainLinks(reopened), [edge])
  const removed = changeChain(reopened, edge, true)
  assert.deepEqual(profileToPersistedConfig({ ...reopenedProfile, outbounds: removed }).outbounds, input.outbounds)
})

test('socket settings can be toggled without removing a chain', () => {
  const chain = { dialerProxy: 'd' }
  assert.equal(editableSocketOptions(chain), undefined)
  const enabled = updateSocketOptions(chain, { tcpFastOpen: true })
  assert.deepEqual(enabled, { ...chain, tcpFastOpen: true })
  assert.deepEqual(updateSocketOptions(enabled, undefined), chain)
})

test('opaque outbounds and dependent paths cannot close a hidden cycle', () => {
  const { profile } = importRawToProfile({ outbounds: [
    { protocol: 'freedom', tag: 'a' },
    { protocol: 'unknown', tag: 'b', streamSettings: { sockopt: { dialerProxy: 'a' } } },
    { protocol: 'freedom', tag: 'c', streamSettings: { sockopt: { dialerProxy: 'b' } } },
  ] })
  assert.ok(profile.outbounds)
  assert.deepEqual(chainTargets(profile.outbounds, 'a'), [])
  for (const target of ['b', 'c']) assert.equal(changeChain(profile.outbounds, { source: 'a', target }), profile.outbounds)
})

test('invalid imported tags never reach the chain list or removal dialog', () => {
  const { profile } = importRawToProfile({ outbounds: [
    { tag: 'old', protocol: 'freedom', proxySettings: { tag: {} } },
    { tag: 'new', protocol: 'freedom', streamSettings: { sockopt: { dialerProxy: [] } } },
  ] })
  assert.ok(profile.outbounds)
  assert.deepEqual(chainLinks(profile.outbounds), [])
})

for (const transportLayer of [true, false]) {
  test('legacy chain preserves transportLayer=' + transportLayer + ' when edited or left unchanged', () => {
    const { profile } = importRawToProfile({ outbounds: [
      { tag: 'a', protocol: 'freedom', proxySettings: { tag: 'b', transportLayer } },
      { tag: 'b', protocol: 'freedom' }, { tag: 'c', protocol: 'freedom' },
    ] })
    assert.ok(profile.outbounds)
    const [existing] = chainLinks(profile.outbounds)
    assert.equal(changeChain(profile.outbounds, existing), profile.outbounds)
    const outbounds = changeChain(profile.outbounds, { ...existing, target: 'c' })
    const reopened = importRawToProfile(profileToPersistedConfig({ ...profile, outbounds })).profile
    assert.deepEqual(reopened.outbounds?.[0], { ...profile.outbounds[0], proxySettings: { tag: 'c', transportLayer } })
  })
}

test('mixed links are distinct and deleting either leaves the other intact', () => {
  const { profile } = importRawToProfile({ outbounds: [
    { tag: 'a', protocol: 'freedom', proxySettings: { tag: 'b', transportLayer: false },
      streamSettings: { sockopt: { dialerProxy: 'c', tcpFastOpen: true } } },
    { tag: 'b', protocol: 'freedom' }, { tag: 'c', protocol: 'freedom' },
  ] })
  assert.ok(profile.outbounds)
  const links = chainLinks(profile.outbounds)
  assert.equal(links.length, 2)
  for (const edge of links) {
    const outbounds = changeChain(profile.outbounds, edge, true)
    const saved = profileToPersistedConfig({ ...profile, outbounds })
    const reopened = importRawToProfile(saved).profile
    assert.deepEqual(chainLinks(reopened.outbounds ?? []), links.filter(link => link !== edge))
  }
})
