import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  matchNativePresetTarget, matchNativePresetSlot, slotSupportsPlacement, presetSlotLabel, presetSlotModes,
  type NativePresetTarget,
} from './native-preset-slots'

const targets: NativePresetTarget[] = [
  { index: 0, name: 'proxy-listener', kind: 'listener', slots: [
    { pointer: '/0/protocol/password', field: 'proxy.password', shape: 'string', path_name: null, hop_index: null },
  ] },
  { index: 2, name: 'vpn-egress', kind: 'egress', slots: [
    { pointer: '/2/client_chains/0/chain/1/protocol/private_key', field: 'wg.private_key', shape: 'string', path_name: 'edge', hop_index: 1 },
    { pointer: '/2/client_chains/0/chain/1/protocol/mtu', field: 'wg.mtu', shape: 'number', path_name: 'edge', hop_index: 1 },
    { pointer: '/2/client_chains/0/chain/1/protocol/amnezia', field: 'wg.amnezia', shape: 'object', path_name: 'edge', hop_index: 1 },
  ] },
]

test('Native preset slots resolve backend-owned positions and types, not client-constructed secret pointers', () => {
  const target = matchNativePresetTarget(targets, { name: 'vpn-egress', kind: 'egress' })!
  const slot = matchNativePresetSlot(target, {
    name: 'vpn-egress', kind: 'egress', pathName: 'edge', hopIndex: 1, field: 'wg.private_key',
  })!
  assert.equal(slot.pointer, '/2/client_chains/0/chain/1/protocol/private_key')
  assert.equal(slot.shape, 'string')
  assert.equal(matchNativePresetSlot(target, { name: 'vpn-egress', kind: 'egress',
    pathName: 'other', hopIndex: 1, field: 'wg.private_key' }), undefined)
  assert.equal(matchNativePresetTarget(targets, { name: 'vpn-egress', kind: 'listener' }), undefined)
  const inbound = matchNativePresetTarget(targets, { name: 'proxy-listener', kind: 'listener' })!
  assert.equal(matchNativePresetSlot(inbound, { name: 'proxy-listener', kind: 'listener',
    legacyFieldPath: '/protocol/password' })?.pointer, '/0/protocol/password')
  assert.equal(slotSupportsPlacement(slot, 'merge'), false)
  assert.equal(slotSupportsPlacement(target.slots![2], 'merge'), true)
  assert.equal(slotSupportsPlacement(target.slots![1], 'concat'), false)
  assert.equal(slotSupportsPlacement(slot, 'replace'), true)
})

test('Multiple WireGuard peers bind only to a server-projected peer index', () => {
  const listener: NativePresetTarget = { index: 3, name: 'wg-native', kind: 'listener', slots: [
    { pointer: '/3/protocol/peers/0/public_key', field: 'wg.peer_public_key', shape: 'string',
      path_name: null, hop_index: null, peer_index: 0 },
    { pointer: '/3/protocol/peers/1/public_key', field: 'wg.peer_public_key', shape: 'string',
      path_name: null, hop_index: null, peer_index: 1 },
    { pointer: '/3/protocol/peers/1/pre_shared_key', field: 'wg.pre_shared_key', shape: 'string',
      path_name: null, hop_index: null, peer_index: 1 },
  ] }
  assert.equal(matchNativePresetSlot(listener, { name: 'wg-native', kind: 'listener',
    peerIndex: 1, field: 'wg.peer_public_key' })?.pointer, '/3/protocol/peers/1/public_key')
  assert.equal(matchNativePresetSlot(listener, { name: 'wg-native', kind: 'listener',
    peerIndex: 0, field: 'wg.pre_shared_key' }), undefined)
  assert.equal(matchNativePresetSlot(listener, { name: 'wg-native', kind: 'listener',
    field: 'wg.peer_public_key' }), undefined)
})

test('REALITY field links resolve the selected target even when several share a listener', () => {
  const listener: NativePresetTarget = { index: 0, name: 'edge', kind: 'listener', slots: [0, 1].map(index => ({
    field: 'reality.private_key', pointer: '/inbounds/edge/protocol/reality_targets/' + index + '/private_key',
    target_index: index, target_kind: 'reality', path_name: null, hop_index: null, shape: 'string',
  })) }
  const intent = { name: listener.name, kind: listener.kind, field: 'reality.private_key' }
  assert.equal(matchNativePresetSlot(listener, { ...intent, targetIndex: 1 }), listener.slots?.[1])
  assert.equal(matchNativePresetSlot(listener, { ...intent, targetIndex: 2 }), undefined)
  assert.deepEqual(listener.slots?.map(slot => presetSlotLabel(slot, () => 'Key')),
    ['Key · REALITY #1', 'Key · REALITY #2'])
  const key = listener.slots![0]
  assert.deepEqual(presetSlotModes(key), ['replace'])
  assert.deepEqual(presetSlotModes({ ...key, field: 'reality.material', shape: 'object' }), ['merge'])
  assert.deepEqual(presetSlotModes({ ...key, field: 'rules', shape: 'array' }), ['replace', 'concat'])
})

test('Native TLS target locations are safe indexed slots suitable for a guarded object merge', () => {
  const listener: NativePresetTarget = { index: 3, name: 'tls-inbound', kind: 'listener', slots: [
    { pointer: '/3/protocol/tls_targets/0', field: 'tls.certificate_pair', shape: 'object',
      path_name: null, hop_index: null, target_index: 0, target_kind: 'tls' },
    { pointer: '/3/protocol/tls_targets/1', field: 'tls.certificate_pair', shape: 'object',
      path_name: null, hop_index: null, target_index: 1, target_kind: 'tls' },
  ] }
  assert.ok(slotSupportsPlacement(listener.slots![0], 'merge'))
  assert.equal(slotSupportsPlacement(listener.slots![0], 'replace'), true)
  assert.equal(slotSupportsPlacement(listener.slots![0], 'concat'), false)
  const ui = readFileSync('src/features/core-editor/ui/blaze/blazecore-presets-section.tsx', 'utf8')
  const workspaceModel = readFileSync('src/features/core-editor/model/blaze-preset-workspace.ts', 'utf8')
  const actions = readFileSync('src/features/core-editor/model/use-blaze-preset-editor.ts', 'utf8')
  assert.ok(workspaceModel.includes('tls.certificate_pair'))
  assert.ok(actions.includes('tlsTargetSlot.pointer'))
  assert.ok(actions.includes('/blazecore-pair'))
  assert.ok(readFileSync('src/features/core-editor/model/use-core-tls-resource-catalog.ts', 'utf8').includes('/api/tls-presets/metadata'))
  assert.ok(actions.includes("setPlacement('merge')"))
  assert.ok(ui.includes('canCreateBlock'))
  assert.ok(ui.includes('tlsAlreadyBound'))
  assert.ok(ui.includes('tlsPairCreatePermission'))
  assert.ok(ui.includes('tlsPairUnsavedDraft'))
  assert.ok(actions.includes('canPrepareTlsBlock: canMutate && canCreateBlock && !documentDirty'))
  assert.ok(ui.includes("{!canCreateBlock && canEdit && <p"))
  assert.ok(ui.includes("{canCreateBlock && documentDirty && canEdit && <p"))
  const route = readFileSync('src/features/core-editor/ui/blaze/blazecore-editor-adapter.tsx', 'utf8')
  assert.ok(route.includes('canCreateBlock={canCreateBlock} documentDirty={dirty}'))
})


test('Draft and permission TLS notices are separately localized', () => {
  for (const language of ['ru', 'en', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
    assert.ok(labels.tlsPairUnsavedDraft?.trim(), `${language}: missing draft notice`)
    assert.ok(labels.tlsPairCreatePermission?.trim(), `${language}: missing permission notice`)
    assert.notEqual(labels.tlsPairUnsavedDraft, labels.tlsPairCreatePermission)
  }
})

test('Xray and BlazeCore share metadata-only TLS inventory with separate owner operations', () => {
  const component = readFileSync('src/features/core-editor/model/use-core-tls-resource-catalog.ts', 'utf8')
  const xray = readFileSync('src/features/core-editor/ui/xray/xray-inbounds-section.tsx', 'utf8')
  const blaze = readFileSync('src/features/core-editor/ui/blaze/blazecore-presets-section.tsx', 'utf8')
  assert.ok(component.includes('/api/tls-presets/metadata'))
  assert.ok(!component.includes('certificate_pem'))
  assert.ok(!component.includes('private_key'))
  assert.ok(xray.includes("useCoreTlsResourceCatalog(detailOpen && inboundSecurityType === 'tls')"))
  assert.ok(xray.includes('<InboundStreamSecuritySettings model={securityPanel}'))
  const security = readFileSync('src/features/core-editor/ui/xray/xray-inbound-security-settings.tsx', 'utf8')
  assert.ok(security.includes("inboundSecurityType === 'tls' && <InboundTlsCertificateSettings model={model.certificates}"))
  const certificates = readFileSync('src/features/core-editor/ui/xray/xray-inbound-tls-certificates.tsx', 'utf8')
  assert.ok(certificates.includes('<InboundTlsResourceCatalog model={model}'))
  assert.ok(certificates.includes('<CoreTlsResourceList resources={tlsCatalog.resources}'))
  assert.ok(certificates.includes('/tls-presets'))
  const blazeActions = readFileSync('src/features/core-editor/model/use-blaze-preset-editor.ts', 'utf8')
  assert.ok(blazeActions.includes('useCoreTlsResourceCatalog(enabled)'))
  assert.ok(blaze.includes('<CoreTlsResourceList'))
  assert.ok(blazeActions.includes('/blazecore-pair'))
})
