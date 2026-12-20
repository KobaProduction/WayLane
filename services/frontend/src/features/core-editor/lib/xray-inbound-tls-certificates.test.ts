import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readTlsCertificateDrafts, writeTlsCertificateDrafts } from './xray-inbound-tls-certificates'

test('Xray TLS import keeps file paths, node-only delivery and OCSP zero distinct from inline content', () => {
  const paths = { certificateFile: '/fixture/cert.pem', keyFile: '/fixture/key.pem', serveOnNode: true, ocspStapling: 0 }
  const inline = { certificate: ['fixture-cert-a', 'fixture-cert-b'], key: ['fixture-key-only'], serveOnNode: false }
  const drafts = readTlsCertificateDrafts([null, 'ignored', paths, inline])
  assert.deepEqual(drafts, [
    { ...paths, mode: 'path', certificate: '', key: '', ocspStapling: '0' },
    { mode: 'content', certificateFile: '', keyFile: '', certificate: 'fixture-cert-a\nfixture-cert-b',
      key: 'fixture-key-only', ocspStapling: '', serveOnNode: false },
  ])
  assert.deepEqual(writeTlsCertificateDrafts({ type: 'tls' }, drafts), { type: 'tls', certificates: [paths, inline] })
})

test('switching TLS certificate modes emits only the currently selected fields', () => {
  const drafts = readTlsCertificateDrafts([{ certificateFile: '/fixture/cert.pem', keyFile: '/fixture/key.pem' }])
  const content = { ...drafts[0], mode: 'content' as const, certificate: '  fixture-line-1\r\n\r\n fixture-line-2  ', key: '', ocspStapling: 'invalid' }
  const security = { type: 'tls', echSockopt: { forceQuery: 'none' } }
  assert.deepEqual(writeTlsCertificateDrafts(security, [content]), {
    ...security,
    certificates: [{ certificate: ['fixture-line-1', 'fixture-line-2'], key: [], serveOnNode: false }],
  })
  assert.equal(drafts[0].mode, 'path')
})

test('removing the last document certificate preserves unrelated TLS settings and the original draft', () => {
  const certificates = Object.freeze([{ certificateFile: '/fixture/cert.pem' }])
  const settings = Object.freeze({ type: 'tls', serverName: 'example.invalid', certificates, verifyPeerCertByName: ['example.invalid'] })
  assert.deepEqual(writeTlsCertificateDrafts(settings, []), { type: 'tls', serverName: 'example.invalid', verifyPeerCertByName: ['example.invalid'] })
  assert.deepEqual(settings.certificates, certificates)
})

test('Xray keeps the catalog reference through edits without copying PEM or path fields', () => {
  const saved = { waylaneTlsPresetId: '23ca81d1-f0c7-408c-a55e-554d62db802f' }
  const drafts = readTlsCertificateDrafts([saved])
  assert.equal(drafts[0].mode, 'preset')
  assert.deepEqual(writeTlsCertificateDrafts({}, drafts), { certificates: [saved] })
})
