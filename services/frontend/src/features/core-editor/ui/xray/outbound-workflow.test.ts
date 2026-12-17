import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDefaultOutbound, createProfile, type Outbound } from '@waylane/xray-config-kit'
import { collectOutboundRequiredIssues } from './outbound-required-fields'
import { updateOutbounds } from './outbound-profile-list'
import { switchOutboundProtocol } from './outbound-section-values'

const translate = (key: string) => key

test('reverse VLESS does not require an address or client UUID', () => {
  const outbound = { protocol: 'vless', tag: 'return', settings: { reverse: { tag: 'handler' } } } as Outbound
  assert.deepEqual(collectOutboundRequiredIssues(outbound, translate), [])
  const incomplete = { ...outbound, settings: { reverse: {} } } as Outbound
  assert.deepEqual(collectOutboundRequiredIssues(incomplete, translate).map(issue => issue.field), ['reverse'])
})

test('custom observers stay untouched when the default observation selector follows changes to outbounds', () => {
  const freedom = createDefaultOutbound({ protocol: 'freedom', tag: 'forward' })
  const dns = createDefaultOutbound({ protocol: 'dns', tag: 'dns' })
  const seed = createProfile({
    outbounds: [freedom, dns],
    raw: { topLevel: {
      observatory: { subjectSelector: ['forward'], probeInterval: '1m' },
      burstObservatory: { subjectSelector: ['manual-tag'] },
    } },
    includeDefaultPolicy: false,
  })
  const next = updateOutbounds(seed, rows => [{ ...rows[0], tag: 'renamed' }, rows[1]])
  assert.deepEqual(next.raw?.topLevel, {
    observatory: { subjectSelector: ['renamed'], probeInterval: '1m' },
    burstObservatory: { subjectSelector: ['manual-tag'] },
  })
})

test('a protocol switch preserves the outbound identity and local bind address', () => {
  const sample = createDefaultOutbound({ protocol: 'vless', tag: 'same-tag', sendThrough: '127.0.0.1' })
  const next = switchOutboundProtocol(sample, 'direct')
  assert.equal(next.protocol, 'freedom')
  assert.equal(next.tag, 'same-tag')
  assert.equal('sendThrough' in next && next.sendThrough, '127.0.0.1')
})
