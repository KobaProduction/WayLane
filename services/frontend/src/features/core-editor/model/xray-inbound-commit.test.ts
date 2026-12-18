import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Inbound, Profile } from '@waylane/xray-config-kit'
import { commitEditedInbound, commitNewInbound } from './xray-inbound-commit'

function fixture() {
  const previous = { tag: 'original', protocol: 'vless', security: { type: 'none' }, transport: { type: 'tcp' } } as unknown as Inbound
  const draft = { ...previous, tag: 'modified' } as Inbound
  const events: string[] = []
  let current = { inbounds: [previous] } as Profile
  const context = {
    assertStreamFormsCommittable: () => { events.push('stream'); return true },
    updateXrayProfile: (update: (profile: Profile) => Profile) => { events.push('profile'); current = update(current) },
    finalizeDetailClose: () => { events.push('close') },
  }
  return { draft, current: () => current, events, context }
}

function newInboundContext(f: ReturnType<typeof fixture>) {
  const { current, events, draft, context } = f
  return {
    ...context, profile: current(), draftInbound: draft,
    isManagedReality: () => { events.push('managed'); return false },
    assertNoPersistBlockingErrors: () => { events.push('existing'); return true },
    assertInboundCreateFields: async () => { events.push('fields'); return true },
    readWireguard: () => ({ mtu: '', reserved: '' }),
    setSelected: (index: number) => { events.push('select:' + index) },
  }
}

function editInboundContext(f: ReturnType<typeof fixture>) {
  const { events, draft, context } = f
  return {
    ...context, inbound: draft, dialogMode: 'edit' as const, selected: 0,
    assertInboundEditMode: () => { events.push('mode'); return true },
    assertUniqueCommitTag: () => { events.push('tag'); return true },
    assertEditFields: async () => { events.push('fields'); return true },
    validateWireguardInboundForCommit: () => { events.push('wireguard'); return true },
    readCommitFields: () => ({ wireguard: { mtu: '', reserved: '' }, vless: { encryption: '', decryption: '', flow: '' } }),
    syncCommittedInboundFields: (next: Inbound) => { events.push('sync:' + next.tag) },
  }
}

test('successful add appends the local draft once, selects its row and then closes', async () => {
  const f = fixture()
  await commitNewInbound(newInboundContext(f))
  assert.deepEqual(f.current().inbounds.map(row => row.tag), ['original', 'modified'])
  assert.deepEqual(f.events, ['managed', 'existing', 'fields', 'stream', 'profile', 'select:1', 'close'])
})

test('an uncommittable new inbound neither writes the profile nor changes panel state', async () => {
  const f = fixture()
  await commitNewInbound({ ...newInboundContext(f), assertStreamFormsCommittable: () => false })
  assert.deepEqual(f.events, ['managed', 'existing', 'fields'])
  assert.deepEqual(f.current().inbounds.map(row => row.tag), ['original'])
})

test('successful edit replaces the local row and reconciles before close', async () => {
  const f = fixture()
  await commitEditedInbound(editInboundContext(f))
  assert.deepEqual(f.current().inbounds.map(row => row.tag), ['modified'])
  assert.deepEqual(f.events, ['mode', 'tag', 'fields', 'wireguard', 'stream', 'profile', 'sync:modified', 'close'])
})

test('failed asynchronous edit validation leaves the current row and dialog untouched', async () => {
  const f = fixture()
  await commitEditedInbound({ ...editInboundContext(f), assertEditFields: async () => false })
  assert.deepEqual(f.events, ['mode', 'tag'])
  assert.deepEqual(f.current().inbounds.map(row => row.tag), ['original'])
})
