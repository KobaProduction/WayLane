import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CORE_EDITOR_ADAPTERS, getCoreEditorAdapter, resolveCoreEditorEngine } from './core-editor-adapters'
import { validationSection } from './validation-location'

const source = (path: string) => readFileSync(`src/features/core-editor/${path}`, 'utf8')

test('Unified editor keeps JSON forms for Xray, WireGuard and BlazeCore without conflating native formats', () => {
  assert.deepEqual(Object.keys(CORE_EDITOR_ADAPTERS), ['xray', 'wg', 'blazecore'])
  for (const engine of Object.keys(CORE_EDITOR_ADAPTERS) as Array<keyof typeof CORE_EDITOR_ADAPTERS>) {
    assert.equal(getCoreEditorAdapter(engine).userDocumentFormat, 'json')
    assert.ok(getCoreEditorAdapter(engine).sections.some(section => section.id === 'advanced'))
    assert.ok(getCoreEditorAdapter(engine).sections.some(section => section.id === 'inbounds'))
    assert.equal(typeof getCoreEditorAdapter(engine).createEmpty, 'function')
    assert.equal(typeof getCoreEditorAdapter(engine).parseDocument, 'function')
    assert.equal(typeof getCoreEditorAdapter(engine).serializeDocument, 'function')
    assert.equal(typeof getCoreEditorAdapter(engine).validateDocument, 'function')
  }
  assert.equal(getCoreEditorAdapter('wg').nativeConfigFormat, 'wireguard')
  assert.equal(getCoreEditorAdapter('blazecore').nativeConfigFormat, 'yaml-compatible-json')
  assert.equal(getCoreEditorAdapter('blazecore').capabilities.advancedMode, 'guarded-document-and-fragments')
  assert.deepEqual(getCoreEditorAdapter('wg').sections.map(section => section.id), ['inbounds', 'advanced'])
  assert.equal(validationSection('wg', '/privateKey'), 'inbounds')
})

test('engine selection is model-driven and keeps UUID routing only as a legacy fallback', () => {
  assert.equal(resolveCoreEditorEngine('17', 'xray'), 'xray')
  assert.equal(resolveCoreEditorEngine('17', 'wg'), 'wg')
  assert.equal(resolveCoreEditorEngine('saved-doc', 'blazecore'), 'blazecore')
  assert.equal(resolveCoreEditorEngine('73213a45-2195-457c-adea-deead27c02b4', null), 'blazecore')
  assert.equal(resolveCoreEditorEngine('17', 'unknown'), 'xray')
})

test('Xray, WireGuard and BlazeCore enter one route and share one editor workspace', () => {
  const route = source('routes/core-editor-page.tsx')
  const pasarguard = source('routes/pasarguard-core-adapter.tsx')
  const blaze = source('routes/blazecore-editor-adapter.tsx')
  const workspace = source('components/shell/core-editor-workspace.tsx')
  const tabs = source('components/shell/core-section-sidebar.tsx')
  const pageRoute = readFileSync('src/pages/_dashboard.nodes.cores.editor.tsx', 'utf8')

  assert.ok(pageRoute.includes("routes/core-editor-page"))
  assert.ok(!pageRoute.includes('BlazeCoreEditorAdapter'))
  assert.ok(route.includes('xray: PasarGuardCoreAdapter'))
  assert.ok(route.includes('wg: PasarGuardCoreAdapter'))
  assert.ok(route.includes('blazecore: BlazeCoreEditorAdapter'))
  assert.ok(pasarguard.includes('<CoreEditorWorkspace'))
  assert.ok(blaze.includes('<CoreEditorWorkspace'))
  assert.ok(pasarguard.includes("searchParams.get('engine') === 'wg'"))
  assert.ok(pasarguard.includes("params.set('engine', next)"))
  assert.ok(workspace.includes('session: CoreEditorSession'))
  assert.ok(workspace.includes('data-core-engine={session.engine}'))
  assert.ok(workspace.includes('useBlocker'))
  assert.ok(workspace.includes('useBeforeUnload'))
  assert.ok(workspace.includes('session.isSaving?.()'))
  assert.ok(pasarguard.includes('isSaving: () => savingRef.current'))
  assert.ok(workspace.includes('<StickySaveBar'))
  assert.ok(tabs.includes('<CoreEditorViewSwitch'))
  assert.ok(pasarguard.includes('<CoreSectionTabs'))
  assert.ok(blaze.includes('<CoreEditorSectionTabs'))
  assert.ok(blaze.includes('fragments'))
  assert.ok(!pasarguard.includes('CoreEditorLayout'))
  assert.ok(!blaze.includes('CoreEditorFrame'))
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.presentation
    for (const key of ['label', 'form', 'json', 'jsonFragments']) assert.ok(labels[key])
  }
})

test('shared tabs use roving focus and arrow/Home/End activation for LTR and RTL', () => {
  const tabs = source('components/shell/core-section-sidebar.tsx')
  assert.ok(tabs.includes('role="tablist"'))
  assert.ok(tabs.includes('onKeyDown={handleTabKeyDown}'))
  assert.ok(tabs.includes('tabIndex={selected ? 0 : -1}'))
  assert.ok(tabs.includes("'[role=\"tab\"]:not(:disabled)'"))
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) assert.ok(tabs.includes(key))
  assert.ok(tabs.includes("getComputedStyle(event.currentTarget).direction === 'rtl'"))
  assert.ok(tabs.includes('tabs[next].focus()'))
  assert.ok(tabs.includes('tabs[next].click()'))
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
  const route = source('routes/blazecore-editor-adapter.tsx')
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
