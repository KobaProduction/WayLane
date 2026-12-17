import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dnsAccountPayload, emptyDNSAccountDraft, type DNSAccount } from './dns-account-contract'
import { validTlsWorkspaceTab } from './tls-workspace-tabs'

const account: DNSAccount = {
  id: 'existing', name: 'Cloudflare', provider: 'cloudflare', created_at: '',
  dns_token_configured: true, zone_token_configured: true, order_count: 2,
}

test('editing never rehydrates or erases existing secrets', () => {
  const draft = { ...emptyDNSAccountDraft(), name: account.name }
  assert.equal(dnsAccountPayload(draft, account), null)
  assert.deepEqual(dnsAccountPayload({ ...draft, name: 'Renamed' }, account), { name: 'Renamed' })
  assert.deepEqual(dnsAccountPayload({ ...draft, dnsToken: 'replacement-fixture' }, account), { dns_token: 'replacement-fixture' })
  assert.deepEqual(dnsAccountPayload({ ...draft, clearZoneToken: true }, account), { zone_token: null })
  assert.deepEqual(dnsAccountPayload({ ...draft, zoneToken: 'replacement-zone' }, account), { zone_token: 'replacement-zone' })
  assert.equal(dnsAccountPayload({ ...draft, clearZoneToken: true, zoneToken: 'replacement-zone' }, account), null)
})

test('creating accounts requires a token and rejects invalid input', () => {
  const draft = { ...emptyDNSAccountDraft(), name: 'New' }
  assert.equal(dnsAccountPayload(draft), null)
  assert.equal(dnsAccountPayload({ ...draft, dnsToken: 'short' }), null)
  assert.equal(dnsAccountPayload({ ...draft, dnsToken: 'fixture\nsecret' }), null)
  assert.deepEqual(dnsAccountPayload({ ...draft, dnsToken: 'fixture-dns-token' }), { name: 'New', dns_token: 'fixture-dns-token' })
})

test('DNS accounts and certificate issuance have separate deep links', () => {
  assert.equal(validTlsWorkspaceTab('dns-accounts'), 'dns-accounts')
  assert.equal(validTlsWorkspaceTab('acme'), 'acme')
})
