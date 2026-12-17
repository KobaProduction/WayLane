import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildManualBinding, emptyManualBindingDraft, parseManualBinding } from './native-anti-dpi-binding'

const profiles = [{ name: 'tls-a', transport: 'tcp' as const }, { name: 'quic-b', transport: 'udp' as const },
  { name: 'pass', transport: 'tcp' as const }]

test('manual binding preserves native scalar and transport-map semantics', () => {
  const draft = emptyManualBindingDraft()
  assert.equal(buildManualBinding(draft), null)
  draft.tcp = 'tls-a'
  assert.equal(buildManualBinding(draft), 'tls-a')
  draft.udp = 'quic-b'
  assert.deepEqual(buildManualBinding(draft), { tcp: 'tls-a', udp: 'quic-b' })
  assert.deepEqual(parseManualBinding(buildManualBinding(draft), profiles), draft)
  assert.deepEqual(parseManualBinding('quic-b', profiles), { ...emptyManualBindingDraft(), udp: 'quic-b' })
})

test('per-protocol branches round-trip action decisions and named profiles without leaking raw imports', () => {
  const draft = emptyManualBindingDraft()
  draft.branches.tls = 'profile:tls-a'
  draft.branches.http = 'pass'
  draft.branches.quic = 'profile:quic-b'
  draft.unmatched.udp = 'reject'
  const binding = { tcp: { tls: 'tls-a', http: { action: 'pass' } },
    udp: { quic: 'quic-b', unmatched: 'reject' } }
  assert.deepEqual(buildManualBinding(draft), binding)
  assert.deepEqual(parseManualBinding(binding, profiles), draft)
  assert.equal(parseManualBinding({ tcp: { tls: 'private-secret-or-unknown' } }, profiles), null)
  assert.equal(parseManualBinding({ tcp: { tls: { action: 'forward' } } }, profiles), null)
  assert.equal(parseManualBinding({ tcp: { tls: 'tls-a', unexpected: 'hidden' } }, profiles), null)
  assert.equal(parseManualBinding({ tcp: 'quic-b' }, profiles), null)
  assert.deepEqual(parseManualBinding({ tcp: { tls: 'pass' } }, profiles)?.branches.tls, 'profile:pass')
})
