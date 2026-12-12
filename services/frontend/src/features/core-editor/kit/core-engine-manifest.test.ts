import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CORE_EDITOR_ENGINE_MANIFEST, editorEngineContract } from './core-engine-manifest'
import { validationSection } from './validation-location'

const source = (path: string) => readFileSync(`src/features/core-editor/${path}`, 'utf8')

test('Unified editor keeps JSON forms for Xray, WireGuard and BlazeCore without conflating native formats', () => {
  assert.deepEqual(Object.keys(CORE_EDITOR_ENGINE_MANIFEST), ['xray', 'wg', 'blazecore'])
  for (const engine of Object.keys(CORE_EDITOR_ENGINE_MANIFEST) as Array<keyof typeof CORE_EDITOR_ENGINE_MANIFEST>) {
    assert.equal(editorEngineContract(engine).userDocumentFormat, 'json')
    assert.ok(editorEngineContract(engine).sections.some(section => section.id === 'advanced'))
    assert.ok(editorEngineContract(engine).sections.some(section => section.id === 'inbounds'))
  }
  assert.equal(editorEngineContract('wg').nativeConfigFormat, 'wireguard')
  assert.equal(editorEngineContract('blazecore').nativeConfigFormat, 'yaml-compatible-json')
  assert.equal(editorEngineContract('blazecore').rawEditing, 'guarded-document-and-fragments')
  assert.deepEqual(editorEngineContract('wg').sections.map(section => section.id), ['inbounds', 'advanced'])
  assert.equal(validationSection('wg', '/privateKey'), 'inbounds')
})

test('The existing unified editor renders WG inside the shared route rather than a separate wrapper', () => {
  const page = source('routes/core-editor-page.tsx')
  const tabs = source('components/shell/core-section-sidebar.tsx')
  const blaze = source('routes/blazecore-document-page.tsx')
  assert.ok(page.includes("activeSection === 'advanced' ? <XrayAdvancedSection /> : <WireGuardCoreForm />"))
  assert.ok(!page.includes('WireGuardCoreEditor'))
  assert.ok(tabs.includes('<CoreEditorViewSwitch'))
  assert.ok(blaze.includes('<CoreEditorViewSwitch'))
  assert.ok(blaze.includes('fragments'))
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.presentation
    for (const key of ['label', 'form', 'json', 'jsonFragments']) assert.ok(labels[key])
  }
})

test('WireGuard PSK generator is reused by three engine forms, without exposing keys in preset metadata', () => {
  const control = source('components/shared/wireguard-psk-input.tsx')
  assert.ok(control.includes('generateWireGuardPresharedKey'))
  for (const path of [
    'components/wg/wireguard-form.tsx',
    'components/blaze/wireguard-editor.tsx',
    'components/blaze/blazecore-egress-hop-fields.tsx',
    'components/xray/outbound-special-protocol-settings.tsx',
  ]) assert.ok(source(path).includes('<WireGuardPresharedKeyInput'), path)
  assert.ok(!source('components/blaze/blazecore-presets-section.tsx').includes('encrypted_document'))
})

test('Native inbound field actions preselect compatible protected preset slots', () => {
  const inbound = source('components/blaze/blazecore-inbounds-section.tsx')
  const route = source('routes/blazecore-document-page.tsx')
  const presets = source('components/blaze/blazecore-presets-section.tsx')
  assert.ok(inbound.includes('onBindPreset(row.name'))
  assert.ok(inbound.includes("'/protocol/private_key'"))
  assert.ok(inbound.includes("'/protocol/password'"))
  assert.ok(route.includes("query.set('presetTarget', entryName)"))
  assert.ok(route.includes("query.set('presetField', fieldPath)"))
  assert.ok(presets.includes('matchNativePresetTarget(workspace.targets, intent)'))
  assert.ok(presets.includes('matchNativePresetSlot(target, intent)'))
  assert.ok(presets.includes('setTargetPointer(slot?.pointer'))
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
    assert.ok(labels.presetLinkToField)
  }
})
