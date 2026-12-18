import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  matchNativePresetTarget, matchNativePresetSlot, slotSupportsPlacement,
  protectedNativeJsonOutline, type NativePresetTarget,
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
  const projection = JSON.stringify(protectedNativeJsonOutline([listener], 8, []))
  assert.ok(projection.includes('peer_index'))
  assert.ok(!projection.includes('peer-secret-value'))
})

test('Redacted JSON structure never includes native endpoints, PSKs or secret-bearing values', () => {
  const outline = protectedNativeJsonOutline(targets, 5, [{
    insertion_mode: 'replace', target_pointer: '/2/client_chains/0/chain/1/protocol/private_key',
    name: 'Shared tunnel key',
  }])
  const json = JSON.stringify(outline)
  assert.ok(json.includes('Shared tunnel key'))
  assert.ok(json.includes('[protected]'))
  assert.ok(!json.includes('vpn.example.org:51820'))
  assert.ok(!json.includes('synthetic-secret'))
  assert.equal(outline.revision, 5)
  assert.equal(outline.entries[1].protected_fields[0].preset, 'Shared tunnel key')
  assert.equal(outline.entries[0].protected_fields[0].preset, null)
  assert.deepEqual(protectedNativeJsonOutline([{ index: 3, name: 'plain', kind: 'pem' }], 1, []).entries[0].protected_fields, [])
})

test('Native protected JSON edits the shared revision-bound document draft', () => {
  const source = readFileSync(
    'src/features/core-editor/ui/blaze/blazecore-native-templates-section.tsx', 'utf8') as string
  const page = readFileSync('src/features/core-editor/model/blaze/use-blaze-editor-state.ts', 'utf8')
  assert.ok(source.includes("mode === 'edit'"))
  const nativeModel = readFileSync('src/features/core-editor/model/use-blaze-native-template.ts', 'utf8')
  assert.ok(nativeModel.includes('/protected-json'))
  assert.ok(!nativeModel.includes('encrypted_native_config'))
  assert.ok(source.includes('onProtectedDraftChange(value)'))
  assert.ok(!source.includes('saveProtected()'))
  assert.ok(page.includes("url + '/editor-document'"))
  assert.ok(page.includes('protectedJsonDirty ? protectedEntries : null'))
  assert.ok(!source.includes('encrypted_native_config'))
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
  const body = JSON.stringify(protectedNativeJsonOutline([listener], 12, []))
  assert.ok(body.includes('/3/protocol/tls_targets/0'))
  assert.ok(!body.includes('secret-sni.example.org'))
  assert.ok(!body.includes('secret-certificate'))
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
  assert.ok(certificates.includes('/tls-presets?tab=bindings'))
  const blazeActions = readFileSync('src/features/core-editor/model/use-blaze-preset-editor.ts', 'utf8')
  assert.ok(blazeActions.includes('useCoreTlsResourceCatalog()'))
  assert.ok(blaze.includes('<CoreTlsResourceList'))
  assert.ok(blazeActions.includes('/blazecore-pair'))
})
