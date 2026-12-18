import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Inbound, Transport } from '@waylane/xray-config-kit'
import { importRawToProfile, profileToPersistedConfig, validateProfileForPersist } from './xray-adapter'
import { applyInboundTransportPatch, applyPartialInbound } from './xray-inbound-draft'
import { buildXhttpMetadataPatch, getXhttpExtraRecord, migrateInboundXhttpRootMetadata, readInboundTransportField, xhttpDefaultPaddingBytes } from './xray-inbound-xhttp'

test('XHTTP field edits do not mutate a shared saved or undo draft', () => {
  const extra = Object.freeze({ xPaddingBytes: '20-40', xPaddingObfsMode: true, sessionIDKey: 'old', untouched: 0 })
  const original = Object.freeze({ type: 'xhttp', path: '/old', mode: 'auto', extra }) as Transport
  const next = applyInboundTransportPatch(original, { PATH: undefined, path: '/new', 'x_padding_bytes': '50-75', sessionIDKey: ' ', xPaddingObfsMode: false })
  assert.deepEqual(next, { type: 'xhttp', path: '/new', mode: 'auto', extra: { xPaddingBytes: '50-75', xPaddingObfsMode: false, untouched: 0 } })
  assert.deepEqual(extra, { xPaddingBytes: '20-40', xPaddingObfsMode: true, sessionIDKey: 'old', untouched: 0 })
  assert.equal(original.type, 'xhttp')
  assert.equal(readInboundTransportField(next as Record<string, unknown>, 'xhttp', 'x_padding_bytes'), '50-75')
  assert.equal(readInboundTransportField(next as Record<string, unknown>, 'xhttp', 'path'), '/new')
})

test('stored XHTTP extra wins over legacy root aliases and migration is idempotent', () => {
  const original = {
    type: 'xhttp', path: '/api', x_padding_bytes: '120-200', sessionIdKey: 'legacy-session',
    extra: { xPaddingBytes: '40-80', extraOption: 0 },
  } as unknown as Transport
  const record = original as Record<string, unknown>
  const migration = migrateInboundXhttpRootMetadata(record, getXhttpExtraRecord(record))
  assert.ok(migration)
  const migrated = applyInboundTransportPatch(original, migration) as Record<string, unknown>
  assert.deepEqual(migrated, {
    type: 'xhttp', path: '/api', extra: { xPaddingBytes: '40-80', extraOption: 0, sessionIDKey: 'legacy-session' },
  })
  assert.equal(migrateInboundXhttpRootMetadata(migrated, getXhttpExtraRecord(migrated)), null)
})

test('explicit XHTTP patches drop empty extras and never replace the transport discriminator', () => {
  const original = { type: 'xhttp', path: '/api', extra: { xPaddingBytes: '20-40' } } as Transport
  const record = original as Record<string, unknown>
  const patch = buildXhttpMetadataPatch(record, getXhttpExtraRecord(record), { xpaddingbytes: '  ' })
  assert.deepEqual(applyInboundTransportPatch(original, { ...patch, type: 'ws' }), { type: 'xhttp', path: '/api' })
  assert.deepEqual(applyInboundTransportPatch({ type: 'ws', path: '/old', host: 'example.invalid' }, { path: '/new', host: undefined, type: 'tcp' }), {
    type: 'ws', path: '/new',
  })
})

function fixtureConfig() {
  return {
    inbounds: [{
      protocol: 'vless', tag: 'xhttp-fixture', port: 443, settings: { clients: [], decryption: 'none' },
      streamSettings: { network: 'xhttp', security: 'none', xhttpSettings: { path: '/fixture', sessionIDPlacement: 'header', sessionIDKey: 'before', sessionIDLength: '4-8' } },
    }],
    outbounds: [{ protocol: 'freedom', tag: 'DIRECT' }],
  }
}

test('native Xray JSON round-trips and compiles exactly the intended edited XHTTP metadata', () => {
  const raw = fixtureConfig()
  const { profile } = importRawToProfile(structuredClone(raw))
  assert.deepEqual(profileToPersistedConfig(profile), raw)
  const original = profile.inbounds[0] as Extract<Inbound, { protocol: 'vless' }>
  const record = original.transport as Record<string, unknown>
  assert.equal(original.transport.type, 'xhttp')
  const metadata = buildXhttpMetadataPatch(record, getXhttpExtraRecord(record), { sessionidkey: 'after' })
  const transport = applyInboundTransportPatch(original.transport, metadata)
  const next = { ...profile, inbounds: [applyPartialInbound(original, { transport })] }
  const expected = fixtureConfig()
  expected.inbounds[0].streamSettings.xhttpSettings.sessionIDKey = 'after'
  assert.equal(validateProfileForPersist(next).ok, true)
  assert.deepEqual(profileToPersistedConfig(next), expected)
  assert.deepEqual(profileToPersistedConfig(profile), raw)
})

test('XHTTP padding controls only synthesize a default for missing, empty or zero-range input', () => {
  assert.equal(xhttpDefaultPaddingBytes(null), '100-1000')
  assert.equal(xhttpDefaultPaddingBytes({ xPaddingBytes: ' 0-0 ' }), '100-1000')
  assert.equal(xhttpDefaultPaddingBytes({ xPaddingBytes: '  ' }), '100-1000')
  assert.equal(xhttpDefaultPaddingBytes({ xPaddingBytes: '100-200' }), undefined)
})
