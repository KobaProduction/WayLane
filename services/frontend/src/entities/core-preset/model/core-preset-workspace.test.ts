import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validCorePresetKind, validCorePresetTab, newPresetFields, safeExistingPresetFields, hasNewPresetMaterial, presetPublicInfo, presetDraftChanged, compatibleCorePresetInbounds } from './core-preset-workspace'

test('Xray preset routes fall back to the catalog and supported kinds', () => {
  assert.equal(validCorePresetKind('reality'), 'reality')
  assert.equal(validCorePresetKind('vless'), 'vless')
  assert.equal(validCorePresetKind('routing'), 'routing')
  assert.equal(validCorePresetKind('unknown'), 'reality')
  assert.equal(validCorePresetTab('bindings'), 'bindings')
  assert.equal(validCorePresetTab('details'), 'details')
  assert.equal(validCorePresetTab('editor'), 'editor')
  assert.equal(validCorePresetTab('none'), 'catalog')
})

test('existing private keys cannot be rehydrated from public summaries', () => {
  const reality = safeExistingPresetFields('reality', { publicKey: 'PUBLIC-SYNTHETIC', shortIds: ['aa'] })
  assert.equal(reality.private_key, '')
  assert.equal(reality.mldsa65_seed, '')
  assert.equal(reality.public_key, '')
  assert.equal(reality.short_ids, '')
  const vless = safeExistingPresetFields('vless', { encryption: 'CLIENT-PUBLIC' })
  assert.equal(vless.decryption, '')
  assert.equal(vless.encryption, '')
  assert.deepEqual(newPresetFields('reality').short_ids, '', 'new REALITY keys need explicit random Short ID')
})

test('create/rotate actions need new secrets and route JSON while rename does not', () => {
  assert.equal(hasNewPresetMaterial('reality', { private_key: '', short_ids: 'aa' }), false)
  assert.equal(hasNewPresetMaterial('reality', { private_key: 'fake-secret', short_ids: 'aa' }), true)
  assert.equal(hasNewPresetMaterial('vless', { decryption: 'server', encryption: '' }), false)
  assert.equal(hasNewPresetMaterial('routing', { routing: '{"rules":[]}' }), true)
  assert.equal(hasNewPresetMaterial('routing', { routing: '{bad}' }), false)
})

test('public metadata does not render private fields', () => {
  const fields = presetPublicInfo('reality', { privateKey: 'SECRET-NOT-FOR-BROWSER', publicKey: 'public-qa', shortIds: ['bb'] })
  assert.deepEqual(fields.map(entry => entry.label), ['Публичный X25519', 'Short IDs', 'ML-DSA65 verify'])
  assert.equal(JSON.stringify(fields).includes('SECRET-NOT-FOR-BROWSER'), false)
})


test('discard confirmation is needed only for edited name or new secret values', () => {
  const existing = { name: 'Safe', data: { publicKey: 'PUBLIC', shortIds: ['aa'] } }
  assert.equal(presetDraftChanged('reality', 'Safe', safeExistingPresetFields('reality', existing.data), existing), false)
  assert.equal(presetDraftChanged('reality', 'Safe renamed', safeExistingPresetFields('reality', existing.data), existing), true)
  assert.equal(presetDraftChanged('reality', 'Safe', { ...newPresetFields('reality'), private_key: 'not-shared' }, existing), true)
  assert.equal(presetDraftChanged('reality', '', newPresetFields('reality')), false)
  assert.equal(presetDraftChanged('reality', 'New', newPresetFields('reality')), true)
})

test('preset usage groups inbound bindings by the actual saved configuration owner', async () => {
  const { groupPresetBindings, findTargetBinding } = await import('./core-preset-workspace')
  const rows = [
    { id: 'a', preset_id: 'p', core_id: 1, kind: 'reality' as const, inbound_tag: 'first' },
    { id: 'b', preset_id: 'p', core_id: 1, kind: 'reality' as const, inbound_tag: 'second' },
    { id: 'c', preset_id: 'p', core_id: 2, kind: 'reality' as const, inbound_tag: 'first' },
    { id: 'd', preset_id: 'other', core_id: 1, kind: 'vless' as const, inbound_tag: 'first' },
  ]
  const grouped = groupPresetBindings(rows.filter(row => row.preset_id === 'p'))
  assert.deepEqual(grouped.map(g => [g.coreId, g.items.map(i => i.inbound_tag)]), [[1, ['first','second']], [2, ['first']]])
  assert.equal(findTargetBinding(rows, 'vless', 1, 'first')?.preset_id, 'other')
  assert.equal(findTargetBinding(rows, 'reality', 1, 'first')?.preset_id, 'p')
  assert.equal(findTargetBinding(rows, 'routing', 1, 'first'), undefined)
})

test('preset catalogue search preserves order and distinguishes a miss', async () => {
  const { searchPresets } = await import('./core-preset-workspace')
  const rows = [{ name: 'Google REALITY' }, { name: 'Other' }, { name: 'Google second' }]
  assert.deepEqual(searchPresets(rows, ' GOOGLE '), [rows[0], rows[2]])
  assert.deepEqual(searchPresets(rows, 'absent'), [])
  assert.deepEqual(searchPresets(rows, ''), rows)
})

test('dirty revision drafts conflict after remote update or deletion, not on matching or clean reads', async () => {
  const { presetRevisionConflict } = await import('./core-preset-workspace')
  const baseline = { id: 'existing', revision: 3 }
  assert.equal(presetRevisionConflict(baseline, { ...baseline }, true), false)
  assert.equal(presetRevisionConflict(baseline, { ...baseline, revision: 4 }, true), true)
  assert.equal(presetRevisionConflict(baseline, { ...baseline, revision: 4 }, false), false)
  assert.equal(presetRevisionConflict(baseline, undefined, true), true)
  assert.equal(presetRevisionConflict(undefined, undefined, true), false)
})

test('compatible preset targets follow authoritative saved Xray inbound capabilities', () => {
  const target = { core_id: 17, core_name: 'Saved Xray', inbounds: [
    { tag: 'reality-vless', protocol: 'vless', security: 'reality' },
    { tag: 'plain-vless', protocol: 'vless', security: 'none' },
    { tag: 'socks-only', protocol: 'socks', security: 'none' },
    { tag: 'tls-trojan', protocol: 'trojan', security: 'tls' },
  ] }
  assert.deepEqual(compatibleCorePresetInbounds('vless', target).map(item => item.tag), ['reality-vless', 'plain-vless'])
  assert.deepEqual(compatibleCorePresetInbounds('reality', target).map(item => item.tag), ['reality-vless'])
  assert.deepEqual(compatibleCorePresetInbounds('routing', target).map(item => item.tag), ['__routing__'])
  assert.deepEqual(compatibleCorePresetInbounds('reality', undefined), [])
  assert.deepEqual(compatibleCorePresetInbounds('vless', undefined), [])
})
