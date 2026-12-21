import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { nativePresetShapeCompatible } from './blaze-native-preset-targets'

const readBlaze = (file: string) => readFileSync(`src/features/core-editor/ui/blaze/${file}`, 'utf8')

test('Native egress opens a shared group-detail dialog with actions on each path', () => {
  const outbounds = readBlaze('blazecore-outbounds-section.tsx')
  const paths = readBlaze('blazecore-egress-paths.tsx')
  assert.ok(outbounds.includes('<CoreEditorDataTable'))
  assert.ok(outbounds.includes('getRowActions={group =>'))
  assert.ok(outbounds.includes('<Dialog open={!!selectedGroup'))
  assert.ok(outbounds.includes('<DialogContent'))
  assert.ok(outbounds.includes('const canEditTopology = canStage && !pending && current && selectedGroup.editable_policy'))
  assert.ok(outbounds.includes('onRemovePath={canEditTopology'))
  assert.ok(outbounds.includes('onEditHop={canEditTopology'))
  assert.ok(outbounds.includes('onInsertHop={canEditTopology'))
  assert.ok(outbounds.includes('onBindPreset={canStage'))
  const inbounds = readBlaze('blazecore-inbounds-section.tsx')
  assert.ok(inbounds.includes('onBindTlsPreset(row.name)'))
  assert.ok(inbounds.includes('/inbounds'))
  assert.ok(outbounds.includes('onMoveHop={canEditTopology'))
  assert.ok(outbounds.includes('onRemoveHop={canEditTopology'))
  assert.ok(paths.includes('onRemovePath(path.member)'))
  assert.ok(paths.includes('group.default === path.member'))
  assert.ok(outbounds.includes('stagedGroupPolicies[group.name]'))
  assert.ok(outbounds.includes('onStageGroupPolicy('))
  assert.ok(!outbounds.includes('selectedGroup.paths.map(path =>'))
})

test('Typed Inbound forms stage into the one document draft and share the guarded JSON preview', () => {
  const page = readFileSync('src/features/core-editor/ui/blaze/blazecore-editor-adapter.tsx', 'utf8')
  const state = readFileSync('src/features/core-editor/model/blaze/use-blaze-editor-state.ts', 'utf8')
  const localProxy = readBlaze('local-proxy-editor.tsx')
  const xhttp = readBlaze('xhttp-editor.tsx')
  const wireguard = readBlaze('wireguard-editor.tsx')
  const reality = readBlaze('reality-editor.tsx')
  assert.ok(state.includes("url + '/editor-document/preview'"))
  assert.ok(state.includes('stageBlazeInbound(changes, change)'))
  assert.ok(page.includes('targetDocument={visualPreview?.document}'))
  assert.ok(page.includes('onStageInbound={stageInbound}'))
  assert.ok(page.includes('draftSnapshot={visualPreview?.inbounds ?? null}'))
  assert.ok(state.includes("previewDocumentChanges(stageBlazeEntry(changes, change), 'nativeEntryRemoveBlocked')"))
  assert.ok(state.includes('const stageEntryRemove = useCallback'))
  assert.ok(localProxy.includes("operation: 'local_proxy_create'"))
  assert.ok(localProxy.includes("operation: 'local_proxy_update'"))
  assert.ok(localProxy.includes('onStage(change)'))
  assert.ok(!localProxy.includes('/local-proxies'))
  assert.ok(xhttp.includes("operation: 'xhttp_create'"))
  assert.ok(xhttp.includes("operation: 'xhttp_update'"))
  assert.ok(xhttp.includes('onStage(change)'))
  assert.ok(!xhttp.includes('/xhttp-listeners'))
  assert.ok(wireguard.includes("operation: 'wireguard_create'"))
  assert.ok(wireguard.includes("operation: 'wireguard_update'"))
  assert.ok(wireguard.includes("operation: 'wireguard_peer_create'"))
  assert.ok(wireguard.includes("operation: 'wireguard_peer_update'"))
  assert.ok(wireguard.includes("operation: 'wireguard_peer_remove'"))
  assert.ok(wireguard.includes('allowPeerOperations &&'))
  assert.ok(!wireguard.includes('/peers'))
  assert.ok(reality.includes("operation: 'reality_create'"))
  assert.ok(reality.includes("operation: 'reality_update'"))
  assert.ok(reality.includes('onStage(change)'))
  assert.ok(!reality.includes('/reality-listeners'))
})

test('Native protected preset picker follows compact PasarGuard selectors', () => {
  const presets = readBlaze('blazecore-presets-section.tsx')
  assert.ok(presets.includes('presetSlotLabel(slot, tr)'))
  assert.ok(presets.includes('modes.length < 2'))
  assert.ok(presets.includes('compatibleCandidates.map(candidate => <SelectItem'))
  const bindingModel = readFileSync('src/features/core-editor/model/blaze-preset-workspace.ts', 'utf8')
  assert.ok(bindingModel.includes('matchedSlot?.shape'))
  assert.ok(bindingModel.includes('target_pointer: targetPointer.trim()'))
  assert.ok(!bindingModel.includes('encrypted_document'))
  assert.ok(!presets.includes('<CoreEditorDataTable'))
  assert.ok(!presets.includes('encrypted_document'))
})

test('Native routing prioritizes the PasarGuard rule table and exposes topology on demand', () => {
  const routing = readBlaze('blazecore-routing-section.tsx')
  const page = readFileSync('src/features/core-editor/ui/blaze/blazecore-editor-adapter.tsx', 'utf8')
  assert.ok(routing.includes('<CoreEditorDataTable'))
  assert.ok(routing.includes('aria-expanded={showTopology}'))
  assert.ok(routing.includes('showTopology && <div'))
  assert.ok(routing.includes('onNavigateOutbounds'))
  assert.ok(!routing.includes('graph.groups.map(group => <div'))
  assert.ok(page.includes("onNavigateOutbounds={() => selectTab('outbounds')}"))
})

test('preset field shapes filter incompatible values and allow pending type resolution', () => {
  assert.equal(nativePresetShapeCompatible('string', 'array'), false)
  assert.equal(nativePresetShapeCompatible('array', 'array'), true)
  assert.equal(nativePresetShapeCompatible('unknown', 'array'), true)
})

test('New group and preset actions are translated in all supported locales', () => {
  const required = ['outboundDetailsTitle', 'presetChooseBlock', 'presetNoCompatible',
    'presetField_reality_material', 'presetField_reality_private_key', 'presetField_reality_short_ids',
    'routeShowTopology', 'routeHideTopology', 'routeManageOutbounds', 'presetChooseField', 'presetPlacement']
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const translations = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
    for (const key of required) assert.ok(translations[key]?.trim(), `${language}: ${key}`)
  }
})

test('Native Inbounds and Outbounds share revision-safe entry deletion, without altering Node', () => {
  const inbounds = readBlaze('blazecore-inbounds-section.tsx')
  const outbounds = readBlaze('blazecore-outbounds-section.tsx')
  const remove = readBlaze('native-entry-remove-dialog.tsx')
  assert.ok(inbounds.includes('<NativeEntryRemoveDialog'))
  assert.ok(outbounds.includes('<NativeEntryRemoveDialog'))
  assert.match(inbounds, /setRemoveEntry\(\{ kind: 'listener', name: row\.name \}\)/)
  assert.ok(outbounds.includes("kind: 'group', name: removeGroup"))
  assert.ok(outbounds.includes('usage.get(group.name)'))
  assert.ok(remove.includes('onStage(target)'))
  assert.ok(inbounds.includes("operation: 'native_entry_remove'"))
  assert.ok(outbounds.includes("operation: 'native_entry_remove'"))
  assert.ok(!remove.includes('encrypted_native_config'))
})
